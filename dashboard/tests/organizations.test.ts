import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { invitation, organization, user } from "../server/schema.ts";
import type { Ability, Role } from "../shared/permissions.ts";
import { ACCOUNT, type Browser, createDashboard, createHost, type Host, readJson } from "./host.ts";

type People = {
  roles: (Role & { id: string | null })[];
  members: { id: string; name: string; role: string }[];
  invitations: { id: string; email: string; role: string }[];
};

type Session = { organizations: { id: string; slug: string; role: Role; channels: { name: string }[] }[] };

const channels = [
  { name: "clock", organization: "acme" },
  { name: "weather", organization: "globex" },
];

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

let revision: string;

beforeEach(async () => {
  host = createHost();
  revision = host.publish("1.0.1");
  dashboard = createDashboard(host, { channels });
  await dashboard.createAccount();
});

afterEach(() => host.close());

const readSession = (browser: Browser) => readJson<Session>(browser.send("GET", "/api/session"));

const readPeople = (browser = dashboard.owner, slug = "acme") =>
  readJson<People>(browser.send("GET", `/api/organizations/${slug}/people`));

const findPath = async (name: string) =>
  `/api/organizations/acme/members/${(await readPeople()).members.find((member) => member.name === name)?.id}`;

const changeRole = async (browser: Browser, name: string, role: unknown) =>
  browser.send("PUT", `${await findPath(name)}/role`, { role });

const remove = async (browser: Browser, name: string) => browser.send("DELETE", await findPath(name));

const accept = (browser: Browser, id: string) => browser.send("POST", `/api/invitations/${id}/accept`);

const ROLES_PATH = "/api/organizations/acme/roles";

const addRole = async (name: string, abilities: readonly Ability[], browser = dashboard.owner) => {
  const { status } = await browser.send("POST", ROLES_PATH, { name, abilities });

  return { status, id: (await readPeople()).roles.find((role) => role.name === name)?.id };
};

describe("an organization", () => {
  test("shows its channels only to its members", async () => {
    const other = await dashboard.createPerson("owner", "other", "globex");

    expect((await readSession(other)).organizations).toMatchObject([
      { slug: "globex", channels: [{ name: "weather" }] },
    ]);
    expect((await other.send("GET", "/api/channels/weather")).status).toBe(200);
    for (const [method, path, body] of [
      ["GET", "/api/channels/clock", undefined],
      ["PUT", "/api/channels/clock/live", { revision }],
      ["DELETE", "/api/channels/clock/live", undefined],
      ["GET", "/api/organizations/acme/people", undefined],
    ] as const) {
      expect((await other.send(method, path, body)).status).toBe(404);
    }

    expect((await dashboard.upload("1.0.2", undefined, other)).status).toBe(404);
  });

  test("cannot be changed by the owner of another one", async () => {
    await dashboard.createPerson("member");

    const other = await dashboard.createPerson("owner", "other", "globex");

    const { id } = await addRole("Tester", []);
    const invitation = await readJson<{ id: string }>(dashboard.invite("acme", "new@example.com", "member"));
    const member = (await findPath("member")).replace("acme", "globex");

    for (const answer of [
      remove(other, "member"),
      changeRole(other, "member", "owner"),
      dashboard.invite("acme", "x@example.com", "member", other),
      other.send("POST", ROLES_PATH, { name: "New", abilities: [] }),
      other.send("GET", "/api/organizations/acme/log"),
      // The own organization in the address, and an id from the other one.
      other.send("DELETE", member),
      other.send("PUT", `${member}/role`, { role: "owner" }),
      other.send("DELETE", `/api/organizations/globex/invitations/${invitation.id}`),
      other.send("PUT", `/api/organizations/globex/roles/${id}`, { name: "Mine", abilities: [] }),
      other.send("DELETE", `/api/organizations/globex/roles/${id}`),
    ]) {
      expect((await answer).status).toBe(404);
    }

    expect(await readPeople()).toMatchObject({
      members: [{ role: "member" }, { role: "owner" }],
      invitations: [{ email: "new@example.com" }],
    });
    expect((await readPeople()).roles.map(({ name }) => name)).toEqual(["owner", "admin", "member", "Tester"]);
  });

  test("that is new in the settings is there for the server admin", async () => {
    const { database, cookies } = dashboard;
    const next = createDashboard(host, {
      database,
      channels: [...channels, { name: "radio", organization: "initech" }],
    });

    for (const [name, value] of cookies) next.cookies.set(name, value);
    expect(next.getSetupCode()).toBe("");
    expect((await readSession(next.owner)).organizations.map(({ slug }) => slug)).toEqual([
      "acme",
      "globex",
      "initech",
    ]);

    const owner = await next.createPerson("owner", "ida", "initech");

    expect((await readSession(owner)).organizations).toMatchObject([{ slug: "initech", role: { name: "owner" } }]);
  });
});

describe("a role", () => {
  const actions = [
    ["owner", 200, 200, 204],
    ["admin", 200, 200, 204],
    ["member", 200, 403, 403],
  ] as const;

  test.each(actions)("%s can do what it should", async (role, upload, makeLive, turnOff) => {
    const browser = await dashboard.createPerson(role, `new-${role}`);

    expect((await browser.send("GET", "/api/channels/clock")).status).toBe(200);
    expect((await dashboard.upload("1.0.2", undefined, browser)).status).toBe(upload);
    expect((await browser.send("PUT", "/api/channels/clock/live", { revision })).status).toBe(makeLive);
    expect((await browser.send("DELETE", "/api/channels/clock/live")).status).toBe(turnOff);
    expect(host.list().includes("current.json")).toBe(turnOff !== 204);
  });

  test("works at once after a change", async () => {
    const browser = await dashboard.createPerson("member");

    expect((await changeRole(dashboard.owner, "member", "admin")).status).toBe(204);
    expect((await browser.send("PUT", "/api/channels/clock/live", { revision })).status).toBe(200);
  });

  test("takes back the invitations that the new role could not send", async () => {
    const admin = await dashboard.createPerson("admin");

    await addRole("Host", ["invite", "upload"]);
    await dashboard.invite("acme", "second@example.com", "admin", admin);
    await dashboard.invite("acme", "third@example.com", "member", admin);
    await changeRole(dashboard.owner, "admin", "Host");
    expect((await readPeople()).invitations).toMatchObject([{ email: "third@example.com" }]);
    await changeRole(dashboard.owner, "admin", "member");
    expect((await readPeople()).invitations).toEqual([]);
  });

  test("takes back the invitations that it cannot send any more", async () => {
    const send = async (name: string, abilities: readonly Ability[], id?: string | null) =>
      (await dashboard.send("PUT", `${ROLES_PATH}/${id}`, { name, abilities })).status;
    const host = await addRole("Host", ["invite", "upload"]);
    const guest = await addRole("Guest", []);
    const ada = await dashboard.createPerson("Host", "ada");

    for (const [name, role] of [
      ["second", "member"],
      ["third", "Guest"],
    ] as const) {
      expect((await dashboard.invite("acme", `${name}@example.com`, role, ada)).status).toBe(200);
    }
    await dashboard.invite("acme", "fourth@example.com", "Guest");

    expect(await send("Host", ["invite"], host.id)).toBe(204);
    expect((await readPeople()).invitations).toMatchObject([
      { email: "fourth@example.com" },
      { email: "third@example.com" },
    ]);
    expect(await send("Visitor", ["turn-off"], guest.id)).toBe(204);
    expect((await readPeople()).invitations).toMatchObject([{ email: "fourth@example.com", role: "Visitor" }]);
    expect(
      (await readJson<{ entries: unknown[] }>(dashboard.send("GET", "/api/organizations/acme/log"))).entries[0],
    ).toMatchObject({ action: "invitation-canceled", subject: "third@example.com", person: ACCOUNT.name });
  });

  test.each(["member", "admin"] as const)("cannot make its own %s an owner", async (role) => {
    const browser = await dashboard.createPerson(role);

    expect((await changeRole(browser, role, "owner")).status).toBe(403);
    for (const invited of ["owner", "admin,owner", ["owner"]]) {
      const answer = await browser.send("POST", "/api/organizations/acme/invitations", {
        email: "x@example.com",
        role: invited,
      });

      expect(answer.status).toBeGreaterThanOrEqual(400);
    }

    expect((await remove(browser, ACCOUNT.name)).status).toBe(403);
    expect((await readPeople()).members).toHaveLength(2);
  });
});

describe("a role of the organization", () => {
  test("allows only what it says", async () => {
    expect((await addRole("Release manager", ["make-live"])).status).toBe(204);

    const browser = await dashboard.createPerson("Release manager", "rita");

    expect((await readSession(browser)).organizations).toMatchObject([
      { role: { name: "Release manager", abilities: ["make-live"] } },
    ]);
    expect((await browser.send("PUT", "/api/channels/clock/live", { revision })).status).toBe(200);
    expect((await dashboard.upload("1.0.2", undefined, browser)).status).toBe(403);
    expect((await browser.send("DELETE", "/api/channels/clock/live")).status).toBe(403);
    expect((await dashboard.invite("acme", "x@example.com", "member", browser)).status).toBe(403);
    expect((await remove(browser, ACCOUNT.name)).status).toBe(403);
    expect((await addRole("Other", [], browser)).status).toBe(403);
    expect((await browser.send("GET", "/api/organizations/acme/log")).status).toBe(403);
  });

  test("works at once after a change, also under a new name", async () => {
    const { id } = await addRole("Tester", []);
    const browser = await dashboard.createPerson("Tester", "rita");

    await dashboard.invite("acme", "new@example.com", "Tester");
    expect((await dashboard.upload("1.0.2", undefined, browser)).status).toBe(403);
    expect(
      (await dashboard.send("PUT", `${ROLES_PATH}/${id}`, { name: " Uploader ", abilities: ["upload"] })).status,
    ).toBe(204);
    expect((await dashboard.upload("1.0.2", undefined, browser)).status).toBe(200);
    expect(await readPeople()).toMatchObject({
      members: [{ role: "owner" }, { role: "Uploader" }],
      invitations: [{ role: "Uploader" }],
    });
  });

  test("cannot give more than the person has who makes it", async () => {
    await addRole("Lead", ["invite", "manage-people", "manage-roles", "upload"]);

    const lead = await dashboard.createPerson("Lead", "lou");
    const { id } = await addRole("Publisher", ["make-live"]);

    await dashboard.createPerson("Publisher", "pat");
    await dashboard.createPerson("member");

    for (const answer of [
      addRole("Boss", ["upload", "turn-off"], lead),
      lead.send("PUT", `${ROLES_PATH}/${id}`, { name: "Publisher", abilities: [] }),
      lead.send("DELETE", `${ROLES_PATH}/${id}`),
      dashboard.invite("acme", "x@example.com", "admin", lead),
      dashboard.invite("acme", "x@example.com", "Publisher", lead),
      changeRole(lead, "member", "admin"),
      changeRole(lead, "lou", "owner"),
      changeRole(lead, "pat", "member"),
      remove(lead, "pat"),
    ]) {
      expect((await answer).status).toBe(403);
    }

    expect((await addRole("Helper", ["upload"], lead)).status).toBe(204);
    expect((await changeRole(lead, "member", "Helper")).status).toBe(204);
    expect((await dashboard.invite("acme", "x@example.com", "Helper", lead)).status).toBe(200);
    expect((await remove(lead, "member")).status).toBe(204);
  });

  test.each(["owner", "Admin", "tester", "a,b", ",", " ", "-", "x".repeat(41)])(
    "cannot have the name %p",
    async (name) => {
      await addRole("Tester", []);

      expect((await addRole(name, [])).status).toBeOneOf([409, 422]);
      expect((await readPeople()).roles).toHaveLength(4);
    },
  );

  test("stays while someone has it or is invited to it", async () => {
    const { id } = await addRole("Tester", []);
    const path = `${ROLES_PATH}/${id}`;
    const invitation = await readJson<{ id: string }>(dashboard.invite("acme", "new@example.com", "Tester"));

    expect((await dashboard.send("DELETE", path)).status).toBe(409);
    await dashboard.send("DELETE", `/api/organizations/acme/invitations/${invitation.id}`);
    await dashboard.createPerson("Tester", "rita");
    expect((await dashboard.send("DELETE", path)).status).toBe(409);
    await changeRole(dashboard.owner, "rita", "member");
    expect((await dashboard.send("DELETE", path)).status).toBe(204);
    expect((await dashboard.send("DELETE", path)).status).toBe(404);
    expect((await readPeople()).roles).toHaveLength(3);
  });

  test("belongs to one organization", async () => {
    await addRole("Tester", []);

    expect((await dashboard.invite("globex", "x@example.com", "Tester")).status).toBe(404);
  });
});

describe("an invitation", () => {
  const invite = async (role = "member") =>
    (await readJson<{ id: string }>(dashboard.invite("acme", "new@example.com", role))).id;

  test("creates an account for its email address", async () => {
    const id = await invite("admin");
    const browser = dashboard.openBrowser();

    expect(await readJson(browser.send("GET", `/api/invitations/${id}`))).toEqual({
      organization: "acme",
      slug: "acme",
      email: "new@example.com",
      role: "admin",
      hasAccount: false,
    });

    const body = { name: "new", password: ACCOUNT.password, email: "other@example.com", role: "owner" };

    expect((await browser.send("POST", `/api/invitations/${id}/account`, body)).status).toBe(204);
    expect(await readSession(browser)).toMatchObject({
      user: { email: "new@example.com" },
      organizations: [{ slug: "acme", role: { name: "admin" } }],
    });
    expect((await browser.send("GET", `/api/invitations/${id}`)).status).toBe(404);
  });

  test("names the address of an organization that has a new name", async () => {
    const id = await invite();

    await dashboard.send("PUT", "/api/organizations/acme", { name: "Acme Clocks" });
    expect(await readJson(dashboard.send("GET", `/api/invitations/${id}`))).toMatchObject({
      organization: "Acme Clocks",
      slug: "acme",
    });
  });

  test("lets a person be in two organizations", async () => {
    const browser = await dashboard.createPerson("member", "other", "globex");
    const { id } = await readJson<{ id: string }>(dashboard.invite("acme", "other@example.com", "admin"));

    expect(await readJson(browser.send("GET", `/api/invitations/${id}`))).toMatchObject({ hasAccount: true });
    expect((await accept(browser, id)).status).toBe(204);
    expect((await readSession(browser)).organizations).toMatchObject([
      { slug: "acme", role: { name: "admin" } },
      { slug: "globex", role: { name: "member" } },
    ]);
  });

  test("is only for the invited person", async () => {
    const browser = await dashboard.createPerson("member", "other", "globex");

    expect((await accept(browser, await invite())).status).toBe(403);
    expect((await readSession(browser)).organizations).toHaveLength(1);
  });

  test.each(["canceled", "expired"])("does not work when it is %s", async (state) => {
    const id = await invite();

    if (state === "canceled") {
      await dashboard.send("DELETE", `/api/organizations/acme/invitations/${id}`);
    } else {
      dashboard.database
        .update(invitation)
        .set({ expiresAt: new Date(1) })
        .run();
    }

    const path = `/api/invitations/${id}`;
    const body = { name: "new", password: ACCOUNT.password };

    expect((await dashboard.openBrowser().send("GET", path)).status).toBe(404);
    expect((await dashboard.openBrowser().send("POST", `${path}/account`, body)).status).toBe(404);
    expect((await readPeople()).invitations).toEqual([]);
    expect(dashboard.database.select().from(user).all()).toHaveLength(1);
  });

  test("leaves no account behind when the person cannot join", async () => {
    const id = await invite();

    // Better Auth refuses the invitation, because its organization is gone by then.
    dashboard.database.delete(organization).where(eq(organization.slug, "acme")).run();

    const body = { name: "new", password: ACCOUNT.password };

    expect((await dashboard.openBrowser().send("POST", `/api/invitations/${id}/account`, body)).status).toBe(404);
    expect(dashboard.database.select().from(user).all()).toHaveLength(1);
  });

  test("for more than the own role stays secret", async () => {
    const admin = await dashboard.createPerson("admin");
    const member = await dashboard.createPerson("member");

    await invite("owner");
    expect((await readPeople()).invitations).toHaveLength(1);
    expect((await readPeople(admin)).invitations).toEqual([]);
    await dashboard.invite("acme", "second@example.com", "member");
    expect((await readPeople(admin)).invitations).toMatchObject([{ email: "second@example.com" }]);
    expect((await readPeople(member)).invitations).toEqual([]);
  });
});

describe("a removed person", () => {
  test("loses the account with the last organization", async () => {
    const browser = await dashboard.createPerson("member");

    expect((await remove(dashboard.owner, "member")).status).toBe(204);
    expect(await readJson(browser.send("GET", "/api/session"))).toEqual({ status: "signed-out", isNew: false });
    expect(dashboard.database.select().from(user).where(eq(user.name, "member")).all()).toEqual([]);
  });

  test("keeps the account while there is another organization", async () => {
    const browser = await dashboard.createPerson("member", "both", "globex");
    const { id } = await readJson<{ id: string }>(dashboard.invite("acme", "both@example.com", "member"));

    await accept(browser, id);
    expect((await remove(dashboard.owner, "both")).status).toBe(204);
    expect((await readSession(browser)).organizations).toMatchObject([{ slug: "globex" }]);
    expect((await browser.send("GET", "/api/channels/clock")).status).toBe(404);
  });

  test("cannot come back through an invitation of their own", async () => {
    const admin = await dashboard.createPerson("admin", "both", "globex");
    const { id } = await readJson<{ id: string }>(dashboard.invite("acme", "both@example.com", "admin"));

    await accept(admin, id);

    const sent = await readJson<{ id: string }>(dashboard.invite("acme", "second@example.com", "admin", admin));

    await dashboard.invite("acme", "third@example.com", "member");
    await remove(dashboard.owner, "both");
    expect((await dashboard.send("GET", `/api/invitations/${sent.id}`)).status).toBe(404);
    expect((await readPeople()).invitations).toMatchObject([{ email: "third@example.com" }]);
  });

  test("cannot be the last owner", async () => {
    expect((await remove(dashboard.owner, ACCOUNT.name)).status).toBe(409);
    expect((await changeRole(dashboard.owner, ACCOUNT.name, "member")).status).toBe(409);
  });
});
