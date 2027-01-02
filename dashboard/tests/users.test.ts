import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { eq } from "drizzle-orm";

import { createAuth } from "../server/auth.ts";
import { organization, session, twoFactor, user } from "../server/schema.ts";
import { type Admin, createUsers, makeAdmin } from "../server/users.ts";
import { ACCOUNT, type Browser, createDashboard, createHost, createPicture, type Host, readJson } from "./host.ts";

type Session = {
  status: string;
  user?: { name: string; isAdmin: boolean; impersonator: { name: string; email: string } | null };
  organizations?: { slug: string; role: { name: string } }[];
};

type User = { id: string; name: string; isAdmin: boolean; isBlocked: boolean; organizations: string[] };

type Entry = { action: string; subject: string | null; person: string | null; actingAs: string | null };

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

const readSession = (browser: Browser = dashboard.owner) => readJson<Session>(browser.send("GET", "/api/session"));

const findUser = async (name: string) => {
  const users = await readJson<User[]>(dashboard.send("GET", "/api/users"));
  const found = users.find((user) => user.name === name);

  if (!found) throw new Error(`No user ${name}`);

  return found;
};

const send = async (method: string, name: string, action: string, browser: Browser = dashboard.owner) =>
  browser.send(method, `/api/users/${(await findUser(name)).id}${action}`);

const openUsers = () => {
  const { database, vault, outside } = dashboard;
  const options = { database, url: "https://dashboard.example.org", secret: "s".repeat(32), vault, outside };

  return createUsers(createAuth(options), dashboard.database, options.url);
};

const openAdmin = async (name: string): Promise<Admin> => ({
  userId: (await findUser(name)).id,
  actor: { person: name, email: `${name}@example.com`, address: null, browser: null },
  headers: new Headers(),
});

const signIn = (browser: Browser, name: string, password = ACCOUNT.password) =>
  browser.send("POST", "/api/auth/sign-in/email", { email: `${name}@example.com`, password });

const readLog = async (path = "/api/log", browser: Browser = dashboard.owner) =>
  (await readJson<{ entries: Entry[] }>(browser.send("GET", path))).entries;

describe("a server admin", () => {
  test("has the rights of an owner in every organization without being in it", async () => {
    await dashboard.createPerson("owner", "ada");
    expect((await send("PUT", "ada", "/admin")).status).toBe(204);

    const ada = dashboard.openBrowser();

    await signIn(ada, "ada");
    expect((await readSession(ada)).organizations).toMatchObject([
      { slug: "acme", role: { name: "owner" } },
      { slug: "globex", role: { name: "owner" } },
    ]);
    expect((await ada.send("GET", "/api/channels/weather")).status).toBe(200);

    const { id } = await readJson<{ id: string }>(dashboard.invite("globex", "gus@example.com", "owner", ada));

    expect((await dashboard.invite("globex", "GUS@example.com", "member", ada)).status).toBe(409);
    await dashboard.openBrowser().send("POST", `/api/invitations/${id}/account`, {
      name: "gus",
      password: ACCOUNT.password,
    });
    expect((await dashboard.invite("globex", "gus@example.com", "member", ada)).status).toBe(409);
    expect((await findUser("gus")).organizations).toEqual(["globex"]);
  });

  test("keeps the account without an organization", async () => {
    const people = await readJson<{ members: { id: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );

    await dashboard.createPerson("owner", "ada");

    const path = `/api/organizations/acme/members/${people.members[0]?.id}`;

    expect((await dashboard.send("DELETE", path)).status).toBe(204);
    expect((await readSession()).user?.isAdmin).toBe(true);
    createDashboard(host, { channels, database: dashboard.database });
    expect((await readSession()).user?.isAdmin).toBe(true);
  });

  test("loses the role at once, unless nothing would be left", async () => {
    const ada = await dashboard.createPerson("member", "ada");

    await send("PUT", "ada", "/admin");
    expect((await ada.send("GET", "/api/users")).status).toBe(200);
    expect((await send("DELETE", "ada", "/admin")).status).toBe(204);
    expect((await ada.send("GET", "/api/users")).status).toBe(403);

    await send("PUT", "ada", "/admin");

    const people = await readJson<{ members: { id: string; name: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );

    await dashboard.send(
      "DELETE",
      `/api/organizations/acme/members/${people.members.find(({ name }) => name === "ada")?.id}`,
    );
    expect((await send("DELETE", "ada", "/admin")).status).toBe(409);
    expect((await send("DELETE", "ada", "")).status).toBe(204);
  });

  test.each([
    ["DELETE", "/admin"],
    ["PUT", "/block"],
  ] as const)("loses the invitations that they could not send without the role (%s %s)", async (method, action) => {
    await dashboard.createPerson("admin", "ada");
    await send("PUT", "ada", "/admin");

    const ada = dashboard.openBrowser();
    const invite = async (slug: string, role: string) =>
      (await readJson<{ id: string }>(dashboard.invite(slug, `${slug}-${role}@example.com`, role, ada))).id;

    await signIn(ada, "ada");
    await dashboard.createPerson("owner", "gus", "globex");

    const sent = [await invite("acme", "member"), await invite("acme", "owner"), await invite("globex", "member")];

    expect((await send(method, "ada", action)).status).toBe(204);

    const answers = await Promise.all(sent.map((id) => dashboard.send("GET", `/api/invitations/${id}`)));

    expect(answers.map(({ status }) => status)).toEqual([action === "/admin" ? 200 : 404, 404, 404]);
  });

  test("cannot act on their own account, so there is always one", async () => {
    for (const [method, action] of [
      ["DELETE", ""],
      ["DELETE", "/admin"],
      ["PUT", "/block"],
      ["POST", "/session"],
      ["POST", "/password-link"],
    ] as const) {
      expect((await send(method, ACCOUNT.name, action)).status).toBe(409);
    }

    expect((await readSession()).user?.isAdmin).toBe(true);
  });

  test.each(["removeAdmin", "block", "remove"] as const)(
    "stays when two of them use %s on each other",
    async (action) => {
      await dashboard.createPerson("member", "ada");
      await send("PUT", "ada", "/admin");

      // Both requests passed the check of the server before one of them changes something.
      const [one, other] = [await openAdmin(ACCOUNT.name), await openAdmin("ada")];
      const users = openUsers();

      users[action](one, other.userId);
      expect(() => users[action](other, one.userId)).toThrow("Only a server admin can do this.");
      expect((await readSession()).user?.isAdmin).toBe(true);
    },
  );

  test("cannot get into the account of another one", async () => {
    await dashboard.createPerson("member", "ada");
    await send("PUT", "ada", "/admin");

    for (const [method, action] of [
      ["POST", "/session"],
      ["POST", "/password-link"],
      ["DELETE", "/two-steps"],
    ] as const) {
      expect((await send(method, "ada", action)).status).toBe(409);
    }
  });

  test("can be made on the server", async () => {
    const ada = await dashboard.createPerson("member", "ada");

    makeAdmin(dashboard.database, (await findUser("ada")).id);
    expect((await readSession(ada)).user?.isAdmin).toBe(true);
    expect((await readLog())[0]).toMatchObject({ action: "admin-added", subject: "ada@example.com", person: null });
  });
});

describe("the pages of the server", () => {
  const requests = [
    ["GET", "/api/users"],
    ["GET", "/api/log"],
    ["GET", "/api/organizations"],
    ["POST", "/api/organizations"],
    ["DELETE", "/api/organizations/acme"],
    ["DELETE", "/api/users/:id"],
    ["POST", "/api/users/:id/session"],
    ["POST", "/api/users/:id/password-link"],
    ["DELETE", "/api/users/:id/two-steps"],
    ["PUT", "/api/users/:id/admin"],
    ["DELETE", "/api/users/:id/admin"],
    ["PUT", "/api/users/:id/block"],
    ["DELETE", "/api/users/:id/block"],
  ] as const;

  test.each(requests)("%s %s is refused to an owner, also in their own account", async (method, path) => {
    const ada = await dashboard.createPerson("owner", "ada");
    const before = dashboard.database.select().from(user).all();

    for (const name of ["ada", ACCOUNT.name]) {
      const body = method === "POST" ? { name: "Initech" } : undefined;
      const answer = await ada.send(method, path.replace(":id", (await findUser(name)).id), body);

      expect(answer.status).toBe(403);
    }

    expect(dashboard.database.select().from(user).all()).toEqual(before);
    expect((await readSession()).status).toBe("signed-in");
  });
});

describe("a blocked person", () => {
  test("is signed out, and cannot sign in until an admin lets them", async () => {
    const ada = await dashboard.createPerson("member", "ada");

    expect((await send("PUT", "ada", "/block")).status).toBe(204);
    expect((await readSession(ada)).status).toBe("signed-out");

    const answer = await signIn(ada, "ada");

    expect(answer.status).toBe(403);
    expect(await readJson(answer)).toMatchObject({ message: expect.stringContaining("blocked") as string });
    expect((await readSession(ada)).status).toBe("signed-out");
    expect(await findUser("ada")).toMatchObject({ isBlocked: true });
    expect((await send("DELETE", "ada", "/block")).status).toBe(204);
    expect((await signIn(ada, "ada")).status).toBe(200);
    expect((await readLog()).slice(0, 2)).toMatchObject([
      { action: "unblocked", subject: "ada@example.com", person: ACCOUNT.name },
      { action: "blocked", subject: "ada@example.com", person: ACCOUNT.name },
    ]);
  });

  test("cannot come in with a new password", async () => {
    const ada = await dashboard.createPerson("member", "ada");
    const { link } = await readJson<{ link: string }>(send("POST", "ada", "/password-link"));
    const newPassword = "another long password";

    await send("PUT", "ada", "/block");
    await ada.send("POST", "/api/auth/reset-password", { token: link.split("=")[1], newPassword });
    expect((await signIn(ada, "ada", newPassword)).status).toBe(403);
  });
});

test("a password link works once, and ends the other sessions", async () => {
  const ada = await dashboard.createPerson("member", "ada");
  const { link } = await readJson<{ link: string }>(send("POST", "ada", "/password-link"));
  const newPassword = "another long password";
  const reset = () => ada.send("POST", "/api/auth/reset-password", { token: link.split("=")[1], newPassword });

  expect(link).toStartWith("https://dashboard.example.org/?reset=");
  expect((await reset()).status).toBe(200);
  expect((await readSession(ada)).status).toBe("signed-out");
  expect((await reset()).status).toBe(400);
  expect((await signIn(ada, "ada")).status).toBe(401);
  expect((await signIn(ada, "ada", newPassword)).status).toBe(200);
  expect((await readLog())[0]).toMatchObject({ action: "password-link-created", subject: "ada@example.com" });
});

test("the two steps go off for a person who lost their phone", async () => {
  const ada = await dashboard.createPerson("member", "ada");

  await ada.send("POST", "/api/auth/two-factor/enable", { password: ACCOUNT.password });
  expect((await send("DELETE", "ada", "/two-steps")).status).toBe(204);
  expect(dashboard.database.select().from(twoFactor).all()).toEqual([]);

  const entry = { action: "two-steps-removed", subject: "ada@example.com", person: ACCOUNT.name };

  expect((await readLog("/api/account/log", ada))[0]).toMatchObject({ ...entry, address: null });
  expect((await readLog())[0]).toMatchObject(entry);
});

test("a password link from before does not open the account of a new server admin", async () => {
  const ada = await dashboard.createPerson("member", "ada");
  const { link } = await readJson<{ link: string }>(send("POST", "ada", "/password-link"));

  await send("PUT", "ada", "/admin");

  const body = { token: link.split("=")[1], newPassword: "another long password" };

  expect((await ada.send("POST", "/api/auth/reset-password", body)).status).toBe(400);
  expect((await signIn(ada, "ada")).status).toBe(200);
});

test("a password link does not open the account of a person who becomes a server admin meanwhile", async () => {
  const ada = await dashboard.createPerson("member", "ada");
  const admin = await openAdmin(ACCOUNT.name);
  const { id } = await findUser("ada");
  const users = openUsers();
  const created = users.createPasswordLink(admin, id);

  users.makeAdmin(admin, id);

  const body = { token: created.link.split("=")[1], newPassword: "another long password" };

  expect((await ada.send("POST", "/api/auth/reset-password", body)).status).toBe(400);
});

test("a deleted account is gone at once, and the log keeps its address", async () => {
  const ada = await dashboard.createPerson("owner", "ada");

  await ada.send("PUT", "/api/account/picture", createPicture());
  expect((await send("DELETE", "ada", "")).status).toBe(204);
  expect((await readSession(ada)).status).toBe("signed-out");
  expect((await signIn(ada, "ada")).status).toBe(401);
  // Writing to the log also cleans it up.
  await signIn(dashboard.openBrowser(), ACCOUNT.name);
  expect((await readLog())[0]).toMatchObject({ action: "account-deleted", subject: "ada@example.com" });
});

describe("the account of another person", () => {
  let ada: Browser;

  beforeEach(async () => {
    ada = await dashboard.createPerson("member", "ada");
  });

  const enter = () => send("POST", "ada", "/session");

  const leave = () => dashboard.send("DELETE", "/api/impersonation");

  test("opens with its rights, and not with those of the admin", async () => {
    const { id } = await findUser("ada");

    expect((await enter()).status).toBe(204);
    expect(await readSession()).toMatchObject({
      user: { name: "ada", isAdmin: false, impersonator: { name: ACCOUNT.name, email: ACCOUNT.email } },
      organizations: [{ slug: "acme", role: { name: "member" } }],
    });
    expect((await dashboard.send("GET", "/api/users")).status).toBe(403);
    expect((await dashboard.send("PUT", `/api/users/${id}/admin`)).status).toBe(403);
    expect((await dashboard.send("POST", `/api/users/${id}/session`)).status).toBe(403);
    expect((await dashboard.send("PUT", "/api/channels/clock/live", { revision })).status).toBe(403);
    expect((await readSession(ada)).user?.impersonator).toBeNull();
  });

  test("closes again, and the admin is back", async () => {
    await enter();

    const old = [...dashboard.cookies];

    expect((await leave()).status).toBe(204);
    expect(await readSession()).toMatchObject({ user: { name: ACCOUNT.name, isAdmin: true, impersonator: null } });
    expect((await readSession(ada)).status).toBe("signed-in");

    const copy = dashboard.openBrowser();

    for (const [name, value] of old) copy.cookies.set(name, value);
    expect((await readSession(copy)).status).toBe("signed-out");
    expect((await ada.send("DELETE", "/api/impersonation")).status).toBe(204);
    expect((await readSession(ada)).status).toBe("signed-in");
  });

  test.each([
    ["is blocked and unblocked", "PUT", "/block", "DELETE", "/block"],
    ["is no admin for a while", "DELETE", "/admin", "PUT", "/admin"],
  ] as const)("stays closed for an admin who %s", async (_, method, action, backMethod, backAction) => {
    const grace = await dashboard.createPerson("member", "grace");

    await send("PUT", "grace", "/admin");
    await send("POST", "ada", "/session", grace);
    expect((await readSession(grace)).user?.name).toBe("ada");
    await send(method, "grace", action);
    await send(backMethod, "grace", backAction);
    expect((await readSession(grace)).status).toBe("signed-out");
  });

  test("closes once for two requests at the same time, and the admin stays signed in", async () => {
    await enter();
    await Promise.all([leave(), leave()]);
    await leave();
    expect(await readSession()).toMatchObject({ user: { name: ACCOUNT.name, isAdmin: true, impersonator: null } });
  });

  test.each([
    ["POST", "/api/auth/change-password"],
    ["POST", "/api/auth/two-factor/enable"],
    ["POST", "/api/auth/two-factor/disable"],
    ["POST", "/api/auth/two-factor/verify-totp"],
    ["GET", "/api/auth/passkey/generate-register-options"],
    ["POST", "/api/auth/passkey/verify-registration"],
    ["POST", "/api/auth/passkey/delete-passkey"],
    ["POST", "/api/auth/sign-out"],
    ["DELETE", "/api/apps/some-app"],
    ["GET", "/api/account/sessions"],
    ["DELETE", "/api/account/sessions"],
    ["DELETE", "/api/account/sessions/some-session"],
  ])("does not let the admin change how the person signs in (%s %s)", async (method, path) => {
    await enter();

    const body = { currentPassword: ACCOUNT.password, newPassword: "another long password" };

    expect((await dashboard.send(method, path, method === "GET" ? undefined : body)).status).toBe(403);
  });

  test("names the admin in every log", async () => {
    await enter();
    await dashboard.upload("1.0.2");
    await dashboard.send("PUT", "/api/account/picture", createPicture());
    await leave();

    const actor = { person: ACCOUNT.name, actingAs: "ada" };

    expect((await readLog("/api/organizations/acme/log"))[0]).toMatchObject({ action: "uploaded", ...actor });
    expect((await readLog())[0]).toMatchObject({ action: "impersonated", person: ACCOUNT.name, actingAs: null });
    expect((await readLog("/api/account/log", ada)).slice(0, 2)).toMatchObject([
      { action: "picture-changed", address: null, ...actor },
      { action: "impersonated", address: null, person: ACCOUNT.name },
    ]);
  });

  test.each(["blocked", "demoted", "deleted"])("closes at once when the admin is %s", async (state) => {
    await enter();

    const isAdmin = eq(user.email, ACCOUNT.email);

    if (state === "deleted") dashboard.database.delete(user).where(isAdmin).run();
    else {
      dashboard.database
        .update(user)
        .set(state === "blocked" ? { banned: true } : { role: "user" })
        .where(isAdmin)
        .run();
    }

    expect((await dashboard.send("GET", "/api/channels/clock")).status).toBe(401);
    expect(
      dashboard.database
        .select()
        .from(session)
        .all()
        .some(({ impersonatedBy }) => impersonatedBy),
    ).toBe(false);
  });

  test.each(["changed", "reset"])("closes when the password of the admin is %s", async (state) => {
    await enter();

    const other = dashboard.openBrowser();
    const newPassword = "another long password";

    if (state === "changed") {
      const body = { currentPassword: ACCOUNT.password, newPassword, revokeOtherSessions: true };

      await signIn(other, ACCOUNT.name);
      expect((await other.send("POST", "/api/auth/change-password", body)).status).toBe(200);
    } else {
      const info = spyOn(console, "info").mockImplementation(() => {});

      try {
        await other.send("POST", "/api/auth/request-password-reset", { email: ACCOUNT.email });

        const token = String(info.mock.calls[0]?.[0]).split("?reset=")[1];

        expect((await other.send("POST", "/api/auth/reset-password", { token, newPassword })).status).toBe(200);
      } finally {
        info.mockRestore();
      }
    }

    expect((await dashboard.send("GET", "/api/channels/clock")).status).toBe(401);
  });

  test("leads to the sign-in when the session of the admin is over", async () => {
    dashboard.database
      .delete(session)
      .where(eq(session.userId, (await findUser("ada")).id))
      .run();
    await enter();

    const { id } =
      dashboard.database.select({ id: user.id }).from(user).where(eq(user.email, ACCOUNT.email)).all()[0] ?? {};

    dashboard.database
      .delete(session)
      .where(eq(session.userId, id ?? ""))
      .run();
    expect((await leave()).status).toBe(204);
    expect((await readSession()).status).toBe("signed-out");
    expect(dashboard.database.select().from(session).all()).toEqual([]);
  });

  test("does not give the rights of an admin that the person gets meanwhile", async () => {
    const { id } = await findUser("ada");

    await enter();
    makeAdmin(dashboard.database, id);
    expect((await readSession()).user?.isAdmin).toBe(false);
    expect((await dashboard.send("GET", "/api/users")).status).toBe(403);
  });
});

describe("an organization of the server", () => {
  const create = (name: string) => readJson<{ slug: string }>(dashboard.send("POST", "/api/organizations", { name }));

  test.each([
    ["Initech", "initech"],
    [" Café  & Söhne ", "cafe-sohne"],
    ["日本", "organization"],
    ["Acme", "acme-2"],
  ])("with the name %p is %p in the settings", async (name, slug) => {
    expect(await create(name)).toEqual({ slug });
  });

  test("starts empty, and only a server admin sees it", async () => {
    const ada = await dashboard.createPerson("owner", "ada");

    await create("Initech");
    expect(await readJson(dashboard.send("GET", "/api/organizations"))).toEqual([
      expect.objectContaining({ slug: "acme", people: 2, channels: 1 }),
      expect.objectContaining({ slug: "globex", people: 1, channels: 1 }),
      expect.objectContaining({ name: "Initech", slug: "initech", people: 0, channels: 0, picture: null }),
    ]);
    expect((await readSession(ada)).organizations).toHaveLength(1);
    expect((await ada.send("GET", "/api/organizations/initech/people")).status).toBe(404);
  });

  test("gets its owner first", async () => {
    const { slug } = await create("Initech");

    expect((await dashboard.invite(slug, "ada@example.com", "member")).status).toBe(409);
    await dashboard.createPerson("owner", "ada", slug);
    expect((await dashboard.invite(slug, "ida@example.com", "member")).status).toBe(200);
  });

  test("goes away with the accounts that are in no other one", async () => {
    const { slug } = await create("Initech");
    const ida = await dashboard.createPerson("owner", "ida", slug);

    await dashboard.createPerson("member", "ada");
    expect((await dashboard.send("DELETE", `/api/organizations/${slug}`)).status).toBe(204);
    expect((await readSession(ida)).status).toBe("signed-out");
    expect(
      dashboard.database
        .select()
        .from(user)
        .all()
        .map(({ name }) => name),
    ).toEqual([ACCOUNT.name, "ada"]);
    expect((await dashboard.send("DELETE", `/api/organizations/${slug}`)).status).toBe(404);
    expect((await readLog()).slice(0, 2)).toMatchObject([
      { action: "organization-deleted", subject: "Initech" },
      { action: "organization-created", subject: "Initech" },
    ]);
  });

  test("goes away without the account of a person who joins another one right now", async () => {
    const { slug } = await create("Initech");

    // The account comes first and its organization a moment later.
    dashboard.database.insert(user).values({ id: "ada", name: "ada", email: "ada@example.com" }).run();
    expect((await dashboard.send("DELETE", `/api/organizations/${slug}`)).status).toBe(204);
    expect(dashboard.database.select().from(user).all()).toHaveLength(2);
  });

  test("stays while it has channels", async () => {
    expect((await dashboard.send("DELETE", "/api/organizations/acme")).status).toBe(409);
    expect(dashboard.database.select().from(organization).all()).toHaveLength(2);
  });
});
