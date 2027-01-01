import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { findUserId, turnOffTwoSteps } from "../server/accounts.ts";
import { passkey, session, user } from "../server/schema.ts";
import { ACCOUNT, type Browser, createDashboard, createHost, getCode, type Host, readJson } from "./host.ts";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(async () => {
  host = createHost();
  host.publish("1.0.1");
  dashboard = createDashboard(host);
  await dashboard.createAccount();
});

afterEach(() => host.close());

const readSession = (browser: Browser) =>
  readJson<{ status: string; user?: { hasTwoSteps: boolean } }>(browser.send("GET", "/api/session"));

const signIn = (browser: Browser) =>
  browser.send("POST", "/api/auth/sign-in/email", { email: ACCOUNT.email, password: ACCOUNT.password });

const sendCode = (browser: Browser, code: string) => browser.send("POST", "/api/auth/two-factor/verify-totp", { code });

const askForSecret = (password = ACCOUNT.password) =>
  dashboard.send("POST", "/api/auth/two-factor/enable", { password });

const turnOn = async () => {
  const values = await readJson<{ totpURI: string; backupCodes: string[] }>(askForSecret());

  expect((await sendCode(dashboard.owner, getCode(values.totpURI))).status).toBe(200);

  return values;
};

describe("the second step", () => {
  test("needs the password, and is on only after the first right code", async () => {
    expect((await askForSecret("wrong password")).status).toBe(400);

    const { totpURI } = await readJson<{ totpURI: string }>(askForSecret());

    expect(totpURI).toStartWith("otpauth://totp/qml-ota:");
    expect((await sendCode(dashboard.owner, "000000")).status).toBe(401);
    expect(await readSession(dashboard.owner)).toMatchObject({ user: { hasTwoSteps: false } });
    expect((await sendCode(dashboard.owner, getCode(totpURI))).status).toBe(200);
    expect(await readSession(dashboard.owner)).toMatchObject({ user: { hasTwoSteps: true } });
  });

  test("gives no session for the password alone", async () => {
    const { totpURI } = await turnOn();
    const browser = dashboard.openBrowser();

    expect(await readJson(signIn(browser))).toMatchObject({ twoFactorRedirect: true });
    expect(await readSession(browser)).toMatchObject({ status: "signed-out" });
    expect((await browser.send("GET", "/api/channels/clock")).status).toBe(401);
    expect((await sendCode(browser, getCode(totpURI))).status).toBe(200);
    expect(await readSession(browser)).toMatchObject({ status: "signed-in" });
  });

  test("does not take a code without the password", async () => {
    const { totpURI } = await turnOn();
    const browser = dashboard.openBrowser();

    expect((await sendCode(browser, getCode(totpURI))).status).toBe(401);
    expect(await readSession(browser)).toMatchObject({ status: "signed-out" });
  });

  test("takes each backup code once", async () => {
    const { backupCodes } = await turnOn();
    const use = async () => {
      const browser = dashboard.openBrowser();

      await signIn(browser);

      return browser.send("POST", "/api/auth/two-factor/verify-backup-code", { code: backupCodes[0] });
    };

    expect((await use()).status).toBe(200);
    expect((await use()).status).toBe(401);
  });

  test("cannot be guessed without a limit", async () => {
    const { totpURI } = await turnOn();
    const browser = dashboard.openBrowser();

    await signIn(browser);
    for (let attempt = 0; attempt < 10; attempt++) await sendCode(browser, "000000");
    await signIn(browser);

    expect((await sendCode(browser, getCode(totpURI))).ok).toBe(false);
    expect(await readSession(browser)).toMatchObject({ status: "signed-out" });
  });

  test("goes off with the password", async () => {
    await turnOn();

    const turnOff = (password: string) => dashboard.send("POST", "/api/auth/two-factor/disable", { password });

    expect((await turnOff("wrong password")).status).toBe(400);
    expect((await turnOff(ACCOUNT.password)).status).toBe(200);
    expect(await readJson(signIn(dashboard.openBrowser()))).not.toHaveProperty("twoFactorRedirect");
  });

  test("goes off from the server for a person who lost their phone", async () => {
    await turnOn();

    const browser = dashboard.openBrowser();

    expect(findUserId(dashboard.database, "nobody@example.com")).toBeUndefined();
    turnOffTwoSteps(dashboard.database, findUserId(dashboard.database, ACCOUNT.email.toUpperCase()) ?? "");
    await signIn(browser);
    expect(await readSession(browser)).toMatchObject({ status: "signed-in" });
  });
});

describe("a passkey", () => {
  const addRow = (userId: string, id: string, name: string | null) =>
    dashboard.database
      .insert(passkey)
      .values({
        id,
        name,
        userId,
        publicKey: "key",
        credentialID: id,
        counter: 0,
        deviceType: "multiDevice",
        backedUp: true,
        createdAt: new Date(1000),
        aaguid: "00000000-0000-0000-0000-000000000000",
      })
      .run();

  const getOwner = () => dashboard.database.select({ id: user.id }).from(user).all()[0]?.id ?? "";

  test("has to check the person, because it takes the place of both steps", async () => {
    const register = await readJson(dashboard.send("GET", "/api/auth/passkey/generate-register-options"));
    const signIn = await readJson(
      dashboard.openBrowser().send("GET", "/api/auth/passkey/generate-authenticate-options"),
    );

    expect(register).toMatchObject({
      rp: { id: "dashboard.example.org", name: "qml-ota" },
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    expect(signIn).toMatchObject({ rpId: "dashboard.example.org", userVerification: "required" });
  });

  test("needs a session that is not old", async () => {
    dashboard.database
      .update(session)
      .set({ createdAt: new Date(Date.now() - 2 * 86_400_000) })
      .run();
    expect((await dashboard.send("GET", "/api/auth/passkey/generate-register-options")).status).toBe(403);
  });

  test("shows its name, and not its key", async () => {
    addRow(getOwner(), "first", "Laptop");
    addRow(getOwner(), "second", null);

    expect(await readJson(dashboard.send("GET", "/api/passkeys"))).toEqual([
      { id: "first", name: "Laptop", added: 1000 },
      { id: "second", name: "Passkey", added: 1000 },
    ]);
  });

  test("belongs to one person", async () => {
    addRow(getOwner(), "first", "Laptop");

    const other = await dashboard.createPerson("admin");
    const change = (path: string, body: object) => other.send("POST", `/api/auth/passkey/${path}`, body);

    expect(await readJson(other.send("GET", "/api/passkeys"))).toEqual([]);
    expect((await change("delete-passkey", { id: "first" })).ok).toBe(false);
    expect((await change("update-passkey", { id: "first", name: "Mine" })).ok).toBe(false);
    expect(dashboard.database.select({ name: passkey.name }).from(passkey).all()).toEqual([{ name: "Laptop" }]);
  });
});
