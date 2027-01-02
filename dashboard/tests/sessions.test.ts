import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { session, user } from "../server/schema.ts";
import { ACCOUNT, type Browser, createDashboard, createHost, type Host, ORIGIN, readJson } from "./host.ts";

const PATH = "/api/account/sessions";

const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";

type Session = {
  id: string;
  started: number;
  isCurrent: boolean;
  organization: string | null;
  admin: string | null;
  browser: string | null;
  address: string | null;
};

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(async () => {
  host = createHost();
  host.publish("1.0.1");
  dashboard = createDashboard(host);
  await dashboard.createAccount();
});

afterEach(() => host.close());

const signIn = async (address = "203.0.113.9") => {
  const browser = dashboard.openBrowser();
  const answer = await browser.send(
    "POST",
    "/api/auth/sign-in/email",
    { email: ACCOUNT.email, password: ACCOUNT.password },
    { ...ORIGIN, "X-Forwarded-For": address, "User-Agent": FIREFOX },
  );

  expect(answer.status).toBe(200);

  return browser;
};

const list = (browser: Browser = dashboard.owner) => readJson<Session[]>(browser.send("GET", PATH));

const isOpen = async (browser: Browser) =>
  (await readJson<{ status: string }>(browser.send("GET", "/api/session"))).status === "signed-in";

const readLog = async (browser: Browser = dashboard.owner) =>
  (
    await readJson<{ entries: { action: string; subject: string | null; person: string | null }[] }>(
      browser.send("GET", "/api/account/log"),
    )
  ).entries;

const findId = (name: string) =>
  dashboard.database.select({ id: user.id }).from(user).where(eq(user.name, name)).get()?.id ?? "";

describe("the sessions of an account", () => {
  test("name the browser and its address, and start with the one that asks", async () => {
    await signIn();

    const sessions = await list();

    expect(sessions).toMatchObject([
      { isCurrent: true, admin: null, organization: null },
      { isCurrent: false, browser: "Firefox on Windows", address: "203.0.113.9", admin: null, organization: null },
    ]);
    expect(Date.now() - (sessions[1]?.started ?? 0)).toBeLessThan(60_000);
  });

  test("have the short form of a long address", async () => {
    await signIn("2001:db8:85a3::8a2e:370:7334");
    expect((await list())[1]?.address).toBe("2001:db8:85a3::");
  });

  test("never show what opens them", async () => {
    await signIn();

    const text = JSON.stringify(await list());

    for (const { token } of dashboard.database.select({ token: session.token }).from(session).all()) {
      expect(text).not.toContain(token);
    }
  });

  test("leave out the ones that ended, and the ones of other people", async () => {
    await signIn();
    await dashboard.createPerson("member", "ada");
    dashboard.database
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.userAgent, FIREFOX))
      .run();
    expect(await list()).toMatchObject([{ isCurrent: true }]);
  });
});

describe("the end of a session", () => {
  test("signs out that browser at once, and only that one", async () => {
    const [first, second] = [await signIn(), await signIn()];
    const id = (await list(first)).find(({ isCurrent }) => isCurrent)?.id;

    expect((await dashboard.send("DELETE", `${PATH}/${id}`)).status).toBe(204);
    expect(await isOpen(first)).toBe(false);
    expect(await isOpen(second)).toBe(true);
    expect(await isOpen(dashboard.owner)).toBe(true);
    expect((await readLog())[0]).toMatchObject({
      action: "session-ended",
      subject: "Firefox on Windows",
      person: ACCOUNT.name,
    });
  });

  test("comes for all others, and is in the log only when there are some", async () => {
    const [first, second] = [await signIn(), await signIn()];

    expect((await dashboard.send("DELETE", PATH)).status).toBe(204);
    expect([await isOpen(first), await isOpen(second), await isOpen(dashboard.owner)]).toEqual([false, false, true]);
    await dashboard.send("DELETE", PATH);
    expect((await readLog()).filter(({ action }) => action === "other-sessions-ended")).toHaveLength(1);
  });

  test("never comes from another person", async () => {
    const ada = await dashboard.createPerson("member", "ada");
    const [{ id } = { id: "" }] = await list(ada);

    expect((await dashboard.send("DELETE", `${PATH}/${id}`)).status).toBe(204);
    await dashboard.send("DELETE", PATH);
    expect(await isOpen(ada)).toBe(true);
    expect((await readLog()).map(({ action }) => action)).not.toContain("session-ended");
  });
});

describe("a server admin in the account of another person", () => {
  let ada: Browser;

  beforeEach(async () => {
    ada = await dashboard.createPerson("member", "ada");
    expect((await dashboard.send("POST", `/api/users/${findId("ada")}/session`)).status).toBe(204);
  });

  test("is in the list with their name, and without the place where they are", async () => {
    expect(await list(ada)).toMatchObject([
      { isCurrent: true },
      { isCurrent: false, admin: ACCOUNT.name, browser: null, address: null },
    ]);
  });

  test("stays when the person ends their sessions", async () => {
    const id = (await list(ada)).find(({ admin }) => admin !== null)?.id;

    await ada.send("DELETE", `${PATH}/${id}`);
    await ada.send("DELETE", PATH);
    expect(await list(ada)).toMatchObject([{ isCurrent: true }, { id }]);
    expect((await dashboard.send("GET", "/api/account/log")).status).toBe(200);
    expect((await readLog(ada)).map(({ action }) => action)).not.toContain("session-ended");
  });

  test("has to leave when they sign out their own other browsers", async () => {
    const other = await signIn();

    expect(await list(ada)).toHaveLength(2);
    await other.send("DELETE", PATH);
    expect(await list(ada)).toHaveLength(1);
  });
});
