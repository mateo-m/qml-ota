import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
// eslint-disable-next-line local/no-raw-sql -- The test builds the database of an older version from its SQL files.
import { Database as Sqlite } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";

import { drizzle } from "drizzle-orm/bun-sqlite";

import { turnOffTwoSteps } from "../server/accounts.ts";
import { logAccount, logChannel } from "../server/log.ts";
import { activity, organization, organizationRole, passkey, user } from "../server/schema.ts";
import { describeBrowser } from "../server/visitor.ts";
import { ABILITIES, BUILT_IN, canGive } from "../shared/permissions.ts";
import { ACCOUNT, type Browser, createDashboard, createHost, getCode, type Host, readJson } from "./host.ts";

type Entry = Partial<typeof activity.$inferSelect> & { readonly organization: string | null };

type Log = { readonly entries: readonly Entry[]; readonly next: number | null };

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

let revision: string;

beforeEach(async () => {
  host = createHost();
  revision = host.publish("1.0.1");
  dashboard = createDashboard(host, {
    channels: [
      { name: "clock", organization: "acme" },
      { name: "weather", organization: "globex" },
    ],
  });
  await dashboard.createAccount();
});

afterEach(() => host.close());

const readAccountLog = async (browser: Browser = dashboard.owner) =>
  (await readJson<Log>(browser.send("GET", "/api/account/log"))).entries;

const readLog = async (organization = "acme", before = "") =>
  readJson<Log>(dashboard.send("GET", `/api/organizations/${organization}/log${before}`));

const ownerId = () => dashboard.database.select({ id: user.id }).from(user).all()[0]?.id ?? "";

const signIn = (browser: Browser, password = ACCOUNT.password) =>
  browser.send("POST", "/api/auth/sign-in/email", { email: ACCOUNT.email, password });

describe("the log of an organization", () => {
  test("says what was done, by whom and from where", async () => {
    const people = "/api/organizations/acme";

    await dashboard.send("PUT", "/api/channels/clock/live", { revision });
    await dashboard.upload("1.0.2");
    await dashboard.send("DELETE", "/api/channels/clock/live");
    await dashboard.send("POST", `${people}/roles`, { name: "Tester", abilities: ["upload"] });
    await dashboard.createPerson("Tester", "rita");

    const { members, roles } = await readJson<{
      members: { id: string; name: string }[];
      roles: { id: string; name: string }[];
    }>(dashboard.send("GET", `${people}/people`));
    const member = `${people}/members/${members.find(({ name }) => name === "rita")?.id}`;
    const role = `${people}/roles/${roles.at(-1)?.id}`;

    await dashboard.send("PUT", role, { name: "Uploader", abilities: [] });
    await dashboard.send("PUT", `${member}/role`, { role: "admin" });
    await dashboard.send("DELETE", role);
    await dashboard.send("DELETE", member);

    const { id } = await readJson<{ id: string }>(dashboard.invite("acme", "New@example.com", "member"));

    await dashboard.send("DELETE", `${people}/invitations/${id}`);

    const { entries, next } = await readLog();
    const rita = "rita@example.com";

    expect(next).toBeNull();
    expect(entries.toReversed()).toMatchObject([
      { action: "joined", detail: "owner", person: ACCOUNT.name },
      { action: "live", channel: "clock", version: "1.0.1", revision },
      { action: "uploaded", channel: "clock", version: "1.0.2" },
      { action: "off", channel: "clock" },
      { action: "role-created", subject: "Tester", detail: "upload" },
      { action: "invited", subject: rita, detail: "Tester" },
      { action: "joined", detail: "Tester", person: "rita", email: rita },
      { action: "role-updated", subject: "Uploader", before: "Tester", detail: "" },
      { action: "role-changed", subject: rita, before: "Uploader", detail: "admin" },
      { action: "role-deleted", subject: "Uploader" },
      { action: "removed", subject: rita, detail: "admin" },
      { action: "invited", subject: "new@example.com", detail: "member" },
      { action: "invitation-canceled", subject: "new@example.com", detail: "member" },
    ]);
    for (const { action, person, address, at } of entries) {
      expect(person).toBe(action === "joined" && person !== ACCOUNT.name ? "rita" : ACCOUNT.name);
      expect(address).toStartWith("10.0.");
      expect(at).toBeGreaterThan(Date.now() - 60_000);
    }
  });

  test("holds nothing of another organization, and no failed change", async () => {
    await dashboard.send("PUT", "/api/channels/clock/live", { revision });
    await dashboard.invite("acme", "x@example.com", "nobody");
    expect((await readLog("globex")).entries).toMatchObject([{ action: "joined" }]);
    expect((await readLog()).entries).toHaveLength(2);
  });

  test("stays with the organization when a channel moves to another one", async () => {
    await dashboard.send("PUT", "/api/channels/clock/live", { revision });
    dashboard = createDashboard(host, {
      channels: [{ name: "clock", organization: "globex" }],
      database: dashboard.database,
    });
    await signIn(dashboard.owner);
    expect((await readLog("globex")).entries.filter(({ channel }) => channel === "clock")).toEqual([]);
    expect((await dashboard.read()).activity).toEqual([]);
    expect((await readLog()).entries[0]).toMatchObject({ action: "live", channel: "clock" });
  });

  test("is only for the roles that may read it", async () => {
    const admin = await dashboard.createPerson("admin");
    const member = await dashboard.createPerson("member");

    expect((await admin.send("GET", "/api/organizations/acme/log")).status).toBe(200);
    expect((await member.send("GET", "/api/organizations/acme/log")).status).toBe(403);
  });

  test("comes in pages", async () => {
    for (let index = 0; index < 60; index++) {
      logChannel(dashboard.database, "acme", { channel: "clock", action: "changed", version: `1.0.${index}` });
    }

    const first = await readLog();
    const second = await readLog("acme", `?before=${first.next}`);

    expect(first.entries).toHaveLength(50);
    expect(second).toMatchObject({ next: null });
    expect(new Set([...first.entries, ...second.entries].map(({ id }) => id)).size).toBe(61);
  });
});

describe("the log of an account", () => {
  const getActions = (entries: readonly Entry[]) => entries.map(({ action, detail }) => [action, detail]);

  test("says how someone signed in, and who tried", async () => {
    const browser = dashboard.openBrowser();

    await signIn(browser, "wrong password");
    await signIn(browser);
    await browser.send("POST", "/api/auth/sign-out", {});
    expect(getActions(await readAccountLog())).toEqual([
      ["signed-out", null],
      ["signed-in", "password"],
      ["sign-in-failed", "password"],
      ["admin-added", null],
      ["joined", "owner"],
      ["joined", "owner"],
    ]);
    expect((await readAccountLog()).at(-1)).toMatchObject({ organization: "acme" });
  });

  test("follows the two steps", async () => {
    const { totpURI, backupCodes } = await readJson<{ totpURI: string; backupCodes: string[] }>(
      dashboard.send("POST", "/api/auth/two-factor/enable", { password: ACCOUNT.password }),
    );
    const sendCode = (browser: Browser, code: string) =>
      browser.send("POST", "/api/auth/two-factor/verify-totp", { code });

    await sendCode(dashboard.owner, "000000");
    await sendCode(dashboard.owner, getCode(totpURI));

    const browser = dashboard.openBrowser();

    await signIn(browser);
    await sendCode(browser, "000000");
    await sendCode(browser, getCode(totpURI));

    const other = dashboard.openBrowser();

    await signIn(other);
    await other.send("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] });
    await dashboard.send("POST", "/api/auth/two-factor/generate-backup-codes", { password: ACCOUNT.password });
    await dashboard.send("POST", "/api/auth/two-factor/disable", { password: "wrong password" });
    await dashboard.send("POST", "/api/auth/two-factor/disable", { password: ACCOUNT.password });
    turnOffTwoSteps(dashboard.database, ownerId());

    const entries = await readAccountLog();

    expect(getActions(entries).slice(0, -3)).toEqual([
      ["two-steps-removed", null],
      ["two-steps-off", null],
      ["backup-codes-created", null],
      ["signed-in", "backup-code"],
      ["signed-in", "code"],
      ["sign-in-failed", "code"],
      ["two-steps-on", null],
    ]);
    expect(entries.slice(0, 2)).toMatchObject([{ person: null }, { person: ACCOUNT.name }]);
  });

  test("follows the password", async () => {
    const info = spyOn(console, "info").mockImplementation(() => {});

    try {
      await dashboard.send("POST", "/api/auth/change-password", {
        currentPassword: ACCOUNT.password,
        newPassword: "another long password",
      });
      await dashboard.openBrowser().send("POST", "/api/auth/request-password-reset", { email: ACCOUNT.email });

      const token = /reset=(\S+)/.exec(String(info.mock.calls[0]?.[0]))?.[1];
      const browser = dashboard.openBrowser();

      await browser.send("POST", "/api/auth/reset-password", { token, newPassword: ACCOUNT.password });
      await signIn(browser);
      expect(getActions(await readAccountLog(browser)).slice(0, -3)).toEqual([
        ["signed-in", "password"],
        ["password-reset", null],
        ["reset-asked", null],
        ["password-changed", null],
      ]);
    } finally {
      info.mockRestore();
    }
  });

  test("names the passkey", async () => {
    dashboard.database
      .insert(passkey)
      .values({
        id: "first",
        name: "Laptop",
        userId: ownerId(),
        publicKey: "key",
        credentialID: "first",
        counter: 0,
        deviceType: "multiDevice",
        backedUp: true,
      })
      .run();
    await dashboard.send("POST", "/api/auth/passkey/update-passkey", { id: "first", name: "Work" });
    await dashboard.send("POST", "/api/auth/passkey/delete-passkey", { id: "first" });
    await dashboard.send("POST", "/api/auth/passkey/delete-passkey", { id: "first" });
    expect((await readAccountLog()).slice(0, -3)).toMatchObject([
      { action: "passkey-removed", subject: "Work" },
      { action: "passkey-renamed", subject: "Work", before: "Laptop" },
    ]);
  });

  test("shows a new role, and not where the other person was", async () => {
    const browser = await dashboard.createPerson("member");
    const { members } = await readJson<{ members: { id: string; name: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );
    const id = members.find(({ name }) => name === "member")?.id;

    await dashboard.send("PUT", `/api/organizations/acme/members/${id}/role`, { role: "admin" });
    expect(await readAccountLog(browser)).toMatchObject([
      { action: "role-changed", before: "member", detail: "admin", person: ACCOUNT.name, address: null, browser: null },
      { action: "joined", address: expect.any(String) as string },
    ]);
    expect(await readAccountLog()).toHaveLength(3);
  });

  test("cannot be filled by a stranger", () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      logAccount(dashboard.database, { userId: ownerId(), action: "sign-in-failed" });
    }

    expect(dashboard.database.select().from(activity).all()).toHaveLength(53);
  });

  test("forgets what is older than a year, and the accounts that are gone", async () => {
    const at = Date.now() - 366 * 86_400_000;

    dashboard.database
      .insert(activity)
      .values([
        { userId: ownerId(), action: "signed-in", at },
        { action: "signed-in" },
        { channel: "clock", action: "changed", at },
      ])
      .run();
    await signIn(dashboard.openBrowser());

    const rows = dashboard.database.select({ action: activity.action }).from(activity).all();

    expect(rows.map(({ action }) => action)).toEqual(["joined", "joined", "admin-added", "changed", "signed-in"]);
  });
});

/** An older dashboard, with only the first of its migrations. */
const openOlder = (amount: number) => {
  const sqlite = new Sqlite(":memory:");
  const migrations = `${import.meta.dir}/../migrations`;
  const names = readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .toSorted();
  const migrate = (list: readonly string[]) => {
    for (const name of list) sqlite.run(readFileSync(`${migrations}/${name}`, "utf8"));
  };

  migrate(names.slice(0, amount));

  return { sqlite, finish: () => migrate(names.slice(amount)) };
};

test("the activity of an older dashboard stays", () => {
  const { sqlite, finish } = openOlder(1);

  sqlite.run(
    // eslint-disable-next-line local/no-raw-sql -- Drizzle only knows the tables of this version.
    "INSERT INTO activity (channel, at, action, version, person) VALUES ('clock', 5, 'live', '1.0.1', 'octocat')",
  );
  finish();
  expect(drizzle({ client: sqlite }).select().from(activity).all()).toMatchObject([
    {
      channel: "clock",
      at: 5,
      action: "live",
      version: "1.0.1",
      person: "octocat",
      app: null,
      organizationId: null,
      userId: null,
    },
  ]);
});

test("a role that could do everything in an older dashboard still can", () => {
  const { sqlite, finish } = openOlder(6);
  const database = drizzle({ client: sqlite });
  const earlier = ABILITIES.filter((ability) => ability !== "manage-webhooks");
  const roles = [
    { id: "1", role: "deputy", abilities: earlier.toReversed() },
    { id: "2", role: "guest", abilities: [] },
    { id: "3", role: "almost", abilities: earlier.filter((ability) => ability !== "read-log") },
  ];

  database.insert(organization).values({ id: "1", name: "acme", slug: "acme" }).run();
  database
    .insert(organizationRole)
    .values(roles.map((role) => ({ ...role, organizationId: "1" })))
    .run();
  finish();

  const abilities = database
    .select()
    .from(organizationRole)
    .all()
    .map((role) => role.abilities);

  expect(abilities).toEqual([[...earlier.toReversed(), "manage-webhooks"], [], roles[2]?.abilities ?? []]);
  expect(canGive({ name: "deputy", abilities: abilities[0] ?? [] }, BUILT_IN[1])).toBe(true);
});

test.each([
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    "Edge on Windows",
  ],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on Linux"],
  [
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
    "Chrome on Android",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    "Safari on iPhone",
  ],
  ["curl/8.0", null],
  ["", null],
])("the browser %p is %p", (userAgent, name) => expect(describeBrowser(userAgent)).toBe(name));
