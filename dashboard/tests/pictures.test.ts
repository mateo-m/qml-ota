import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { picture } from "../server/schema.ts";
import { type Browser, createDashboard, createHost, createPicture, type Host, readJson } from "./host.ts";

type Session = {
  user: { picture: string | null };
  organizations: { slug: string; name: string; picture: string | null }[];
};

const MINE = "/api/account/picture";

const ACME = "/api/organizations/acme/picture";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(async () => {
  host = createHost();
  host.publish("1.0.1");
  dashboard = createDashboard(host, {
    channels: [
      { name: "clock", organization: "acme" },
      { name: "weather", organization: "globex" },
    ],
  });
  await dashboard.createAccount();
});

afterEach(() => host.close());

const readSession = (browser: Browser = dashboard.owner) => readJson<Session>(browser.send("GET", "/api/session"));

const save = async (path: string, browser: Browser = dashboard.owner) =>
  (await readJson<{ id: string }>(browser.send("PUT", path, createPicture()))).id;

const readStatus = async (browser: Browser, id: string) => (await browser.send("GET", `/api/pictures/${id}`)).status;

describe("the picture of a person", () => {
  test("is there for everyone in the same organization", async () => {
    const ada = await dashboard.createPerson("member", "ada");
    const bob = await dashboard.createPerson("member", "bob");
    const other = await dashboard.createPerson("owner", "other", "globex");
    const id = await save(MINE, ada);

    expect((await readSession(ada)).user.picture).toBe(id);
    expect(await readJson(bob.send("GET", "/api/organizations/acme/people"))).toMatchObject({
      members: [{ name: "ada", picture: id }, { picture: null }, { picture: null }],
    });
    expect(await readStatus(ada, id)).toBe(200);
    expect(await readStatus(bob, id)).toBe(200);
    expect(await readStatus(other, id)).toBe(404);
    expect(await readStatus(dashboard.openBrowser(), id)).toBe(401);
  });

  test("comes as an image that a browser can keep and never runs", async () => {
    const answer = await dashboard.send("GET", `/api/pictures/${await save(MINE)}`);

    expect(Object.fromEntries(answer.headers)).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    });
  });

  test("replaces the old one, and goes away", async () => {
    const first = await save(MINE);
    const second = await save(MINE);

    expect(dashboard.database.select().from(picture).all()).toHaveLength(1);
    expect(await readStatus(dashboard.owner, first)).toBe(404);
    expect(await readStatus(dashboard.owner, second)).toBe(200);
    expect((await dashboard.send("DELETE", MINE)).status).toBe(204);
    expect((await dashboard.send("DELETE", MINE)).status).toBe(204);
    expect((await readSession()).user.picture).toBeNull();
    expect(
      (await readJson<{ entries: { action: string }[] }>(dashboard.send("GET", "/api/account/log"))).entries
        .map(({ action }) => action)
        .slice(0, 3),
    ).toEqual(["picture-removed", "picture-changed", "picture-changed"]);
  });

  test.each([
    { width: 193 },
    { height: 191 },
    { bytes: 24 },
    { bytes: 200 * 1024 },
    { type: "text/html", text: "<script>alert(1)</script>" },
    { type: "image/svg+xml", text: '<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"/>' },
  ])("cannot be anything else than such a PNG (%p)", async (wrong) => {
    const form = "text" in wrong ? new FormData() : createPicture(wrong);

    if ("text" in wrong) form.set("picture", new File([wrong.text], "picture.png", { type: wrong.type ?? "" }));

    expect((await dashboard.send("PUT", MINE, form)).status).toBe(422);
    expect(dashboard.database.select().from(picture).all()).toEqual([]);
  });
});

describe("the picture of an organization", () => {
  test("is for the roles that may change it, and everyone in it sees it", async () => {
    const member = await dashboard.createPerson("member");
    const admin = await dashboard.createPerson("admin");
    const other = await dashboard.createPerson("owner", "other", "globex");

    expect((await member.send("PUT", ACME, createPicture())).status).toBe(403);
    expect((await other.send("PUT", ACME, createPicture())).status).toBe(404);

    const id = await save(ACME, admin);

    expect((await readSession(member)).organizations).toMatchObject([{ slug: "acme", picture: id }]);
    expect(await readStatus(member, id)).toBe(200);
    expect(await readStatus(other, id)).toBe(404);
    expect((await member.send("DELETE", ACME)).status).toBe(403);
    expect((await admin.send("DELETE", ACME)).status).toBe(204);
    expect((await readSession(member)).organizations).toMatchObject([{ picture: null }]);
  });
});

describe("the name of an organization", () => {
  test("changes on the pages and not in the addresses", async () => {
    const member = await dashboard.createPerson("member");
    const rename = (name: string, browser: Browser = dashboard.owner) =>
      browser.send("PUT", "/api/organizations/acme", { name });

    expect((await rename("Mine", member)).status).toBe(403);
    expect((await rename("  ")).status).toBe(422);
    expect((await rename(" Acme  Devices ")).status).toBe(204);
    expect((await rename("Acme Devices")).status).toBe(204);
    expect((await readSession(member)).organizations).toMatchObject([{ slug: "acme", name: "Acme Devices" }]);

    const { entries } = await readJson<{ entries: { action: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/log"),
    );

    expect(entries[0]).toMatchObject({ action: "organization-renamed", subject: "Acme Devices", before: "acme" });
    expect(entries[1]?.action).toBe("joined");
  });
});
