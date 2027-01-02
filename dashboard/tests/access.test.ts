import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { TextMorph } from "torph";

import { session, user } from "../server/schema.ts";
import { ACCOUNT, createDashboard, createHost, type Host, ORIGIN, readJson } from "./host.ts";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(() => {
  host = createHost();
  host.publish("1.0.1");
  dashboard = createDashboard(host);
});

afterEach(() => host.close());

const readStatus = async (browser = dashboard.owner) =>
  (await readJson<{ status: string }>(browser.send("GET", "/api/session"))).status;

const signIn = (browser = dashboard.owner, password = ACCOUNT.password, headers = {}) =>
  browser.send("POST", "/api/auth/sign-in/email", { email: ACCOUNT.email, password }, { ...ORIGIN, ...headers });

describe("the first account", () => {
  test("needs the setup link", async () => {
    expect((await dashboard.send("GET", "/api/setup/0000")).status).toBe(404);
    expect((await dashboard.send("POST", "/api/setup/0000/account", ACCOUNT)).status).toBe(404);
    expect(await readJson(dashboard.send("GET", "/api/session"))).toEqual({ status: "signed-out", isNew: true });
  });

  test("manages the server, owns each organization, and the link works only once", async () => {
    const path = `/api/setup/${dashboard.getSetupCode()}`;

    expect((await dashboard.send("GET", path)).status).toBe(204);
    expect((await dashboard.send("POST", `${path}/account`, ACCOUNT)).status).toBe(204);
    expect(await readJson(dashboard.send("GET", "/api/session"))).toMatchObject({
      status: "signed-in",
      user: { isAdmin: true, impersonator: null },
      organizations: [{ slug: "acme", role: { name: "owner" }, channels: [{ name: "clock" }] }],
    });
    expect(dashboard.getSetupCode()).toBe("");
    expect((await dashboard.send("POST", `${path}/account`, { ...ACCOUNT, email: "b@example.com" })).status).toBe(404);
  });

  test("is only created once when two requests come together", async () => {
    const path = `/api/setup/${dashboard.getSetupCode()}/account`;
    const create = (email: string) => dashboard.openBrowser().send("POST", path, { ...ACCOUNT, email });
    const answers = await Promise.all([create("a@example.com"), create("b@example.com")]);

    expect(answers.map(({ status }) => status).sort()).toEqual([204, 404]);
    expect(dashboard.database.select().from(user).all()).toHaveLength(1);
  });

  test.each([{ password: "short" }, { email: "no address" }, { name: "" }, { name: "  " }])(
    "needs valid values (%p)",
    async (wrong) => {
      const path = `/api/setup/${dashboard.getSetupCode()}/account`;

      expect((await dashboard.send("POST", path, { ...ACCOUNT, ...wrong })).status).toBe(422);
      expect(dashboard.database.select().from(user).all()).toEqual([]);
    },
  );
});

describe("a session", () => {
  beforeEach(async () => void (await dashboard.createAccount()));

  test("has a cookie that scripts and other sites cannot use", async () => {
    const [cookie] = (await signIn()).headers.getSetCookie();

    for (const part of ["__Secure-", "HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) {
      expect(cookie?.toLowerCase()).toContain(part.toLowerCase());
    }
  });

  test("cannot be made from the database alone", async () => {
    const [row] = dashboard.database.select({ token: session.token }).from(session).all();

    for (const name of dashboard.cookies.keys()) dashboard.cookies.set(name, row?.token ?? "");
    expect(await readStatus()).toBe("signed-out");
  });

  test("ends on the server with the sign-out", async () => {
    const old = [...dashboard.cookies];

    expect((await dashboard.send("POST", "/api/auth/sign-out", {})).status).toBe(200);
    for (const [name, value] of old) dashboard.cookies.set(name, value);
    expect(await readStatus()).toBe("signed-out");
  });

  test("ends after its time", async () => {
    dashboard.database
      .update(session)
      .set({ expiresAt: new Date(1) })
      .run();
    expect(await readStatus()).toBe("signed-out");
  });

  test("ends in the other browsers after a new password", async () => {
    const other = dashboard.openBrowser();
    const newPassword = "another long password";
    const change = (currentPassword: string) =>
      dashboard.send("POST", "/api/auth/change-password", { currentPassword, newPassword, revokeOtherSessions: true });

    await signIn(other);
    expect(await readStatus(other)).toBe("signed-in");
    expect((await change("wrong password")).status).toBe(400);
    expect((await change(ACCOUNT.password)).status).toBe(200);
    expect(await readStatus()).toBe("signed-in");
    expect(await readStatus(other)).toBe("signed-out");
    expect((await signIn(other)).status).toBe(401);
    expect((await signIn(other, newPassword)).status).toBe(200);
  });

  test("cannot be guessed without a limit", async () => {
    const browser = dashboard.openBrowser();
    const signInFrom = (address: string, password: string) =>
      signIn(browser, password, {
        "X-Forwarded-For": `invented, ${address}`,
        "X-Dashboard-Client": crypto.randomUUID(),
      });

    for (let attempt = 0; attempt < 10; attempt++) await signInFrom("192.0.2.1", "wrong");

    expect((await signInFrom("192.0.2.1", ACCOUNT.password)).status).toBe(429);
    expect((await signInFrom("192.0.2.2", ACCOUNT.password)).status).toBe(200);
  });
});

test("a lost password is replaced with the link from the log", async () => {
  await dashboard.createAccount();

  const log = spyOn(console, "info").mockImplementation(() => {});
  const browser = dashboard.openBrowser();
  const ask = (email: string) => browser.send("POST", "/api/auth/request-password-reset", { email });

  try {
    const answers = [await readJson(ask("nobody@example.com")), await readJson(ask(ACCOUNT.email))];
    const token = /reset=(\S+)/.exec(String(log.mock.calls[0]?.[0]))?.[1];
    const reset = () =>
      browser.send("POST", "/api/auth/reset-password", { token, newPassword: "another long password" });

    expect(answers[0]).toEqual(answers[1]);
    expect(log).toHaveBeenCalledTimes(1);
    expect((await reset()).status).toBe(200);
    expect(await readStatus()).toBe("signed-out");
    expect((await signIn(browser, "another long password")).status).toBe(200);
    expect((await reset()).status).toBe(400);
  } finally {
    log.mockRestore();
  }
});

describe("without a session", () => {
  const requests = [
    ["GET", "/api/channels/clock"],
    ["PUT", "/api/channels/clock/live"],
    ["DELETE", "/api/channels/clock/live"],
    ["DELETE", "/api/channels/clock/live/"],
    ["POST", "/api/channels/clock/versions"],
    ["GET", "/api/organizations/acme/people"],
    ["POST", "/api/organizations/acme/invitations"],
    ["DELETE", "/api/organizations/acme/members/1"],
    ["POST", "/api/organizations/acme/roles"],
    ["GET", "/api/organizations/acme/log"],
    ["GET", "/api/organizations/acme/webhooks"],
    ["POST", "/api/organizations/acme/webhooks"],
    ["DELETE", "/api/organizations/acme/webhooks/1"],
    ["POST", "/api/organizations/acme/webhooks/1/secret"],
    ["GET", "/api/organizations/acme/webhooks/1/deliveries"],
    ["GET", "/api/organizations/acme/sso"],
    ["PUT", "/api/organizations/acme/sso"],
    ["DELETE", "/api/organizations/acme/sso"],
    ["POST", "/api/organizations/acme/sso/proof"],
    ["PUT", "/api/organizations/acme/sso/required"],
    ["POST", "/api/auth/sso/link"],
    ["GET", "/api/account/log"],
    ["GET", "/api/account/sessions"],
    ["DELETE", "/api/account/sessions"],
    ["DELETE", "/api/account/sessions/1"],
    ["POST", "/api/invitations/1/accept"],
    ["PUT", "/api/account/picture"],
    ["GET", "/api/pictures/1"],
    ["GET", "/api/users"],
    ["POST", "/api/users/1/session"],
    ["DELETE", "/api/impersonation"],
    ["GET", "/api/organizations"],
    ["POST", "/api/organizations"],
    ["DELETE", "/api/organizations/acme"],
    ["GET", "/api/log"],
    ["GET", "/api/passkeys"],
    ["POST", "/api/auth/two-factor/enable"],
    ["POST", "/api/auth/two-factor/disable"],
    ["GET", "/api/auth/passkey/generate-register-options"],
    ["POST", "/api/auth/passkey/delete-passkey"],
    ["GET", "/api/anything"],
  ] as const;

  test.each(requests)("%s %s is refused", async (method, path) => {
    await dashboard.createAccount();

    const live = host.list();
    const answer = await dashboard.openBrowser().send(method, path, method === "GET" ? undefined : {});

    expect(answer.status).toBe(401);
    expect(host.list()).toEqual(live);
  });

  test.each(["//api/channels/clock", "/API/channels/clock", "/%61pi/channels/clock", "/./api/channels/clock"])(
    "%s gives no data",
    async (path) => {
      const answer = await dashboard.send("GET", path);

      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(await answer.text()).not.toContain("revision");
    },
  );
});

test.each([
  ["POST", "/api/auth/sign-up/email"],
  ["POST", "/api/auth/organization/create"],
  ["POST", "/api/auth/organization/delete"],
  ["POST", "/api/auth/organization/leave"],
  ["POST", "/api/auth/organization/invite-member"],
  ["POST", "/api/auth/organization/accept-invitation"],
  ["POST", "/api/auth/organization/update-member-role"],
  ["POST", "/api/auth/organization/remove-member"],
  ["POST", "/api/auth/organization/create-role"],
  ["POST", "/api/auth/organization/update-role"],
  ["POST", "/api/auth/update-user"],
  ["POST", "/api/auth/admin/set-role"],
  ["POST", "/api/auth/admin/impersonate-user"],
  ["POST", "/api/auth/admin/set-user-password"],
  ["GET", "/api/auth/admin/list-users"],
  ["GET", "/api/auth/get-session"],
  ["GET", "/api/auth/sign-out"],
  ["GET", "/api/auth/sso/start"],
  ["GET", "/api/auth/sso/callback"],
  ["POST", "/api/auth/sso/callback/acme"],
  ["POST", "/api/auth/two-factor/get-totp-uri"],
  ["POST", "/api/auth/two-factor/send-otp"],
  ["GET", "/api/auth/passkey/list-user-passkeys"],
  ["GET", "/api/auth/organization/list-invitations"],
  ["GET", "/api/auth/organization/get-full-organization"],
])("%s %s of Better Auth is closed", async (method, path) => {
  await dashboard.createAccount();

  const answer = await dashboard.send(method, path, method === "GET" ? undefined : ACCOUNT);

  expect(answer.status).toBe(404);
  expect(dashboard.database.select().from(user).all()).toHaveLength(1);
});

test.each(["https://other.example.org", "http://dashboard.example.org", "null", undefined])(
  "a change from another page is refused (%s)",
  async (origin) => {
    await dashboard.createAccount();

    const headers: Record<string, string> = origin ? { Origin: origin } : {};
    const live = host.list();

    expect((await dashboard.send("DELETE", "/api/channels/clock/live", undefined, headers)).status).toBe(403);
    expect((await dashboard.send("POST", "/api/auth/sign-out", {}, headers)).status).toBe(403);
    expect(host.list()).toEqual(live);
    expect(await readStatus()).toBe("signed-in");
  },
);

test.each(["/assets/..%2Findex.html", "/assets/../../secret", "/assets/%2e%2e%2fsecret", "/assets/..%5Csecret"])(
  "%s is not an asset",
  async (path) => {
    await Bun.write(`${host.folder}/secret`, "secret");
    await Bun.write(`${host.folder}/pages/index.html`, "page");
    expect((await dashboard.send("GET", path)).status).toBe(404);
  },
);

test("the pages run no script from another place", async () => {
  await Bun.write(`${host.folder}/pages/index.html`, "page");

  const answer = await dashboard.send("GET", "/");

  expect(await answer.text()).toBe("page");
  expect(answer.headers.get("content-security-policy")).toContain("default-src 'none'; script-src 'self'");
});

test("the styles of Torph are the ones that the pages allow", async () => {
  const style = { dataset: {}, textContent: "" };
  const element = { hasAttribute: () => true, setAttribute: () => {}, toggleAttribute: () => {} };

  // Torph adds its styles first. Nothing after that works here, because this is no real page.
  Object.assign(globalThis, {
    window: { matchMedia: () => ({ addEventListener: () => {} }) },
    document: { createElement: () => style, head: { appendChild: () => {} } },
  });

  try {
    expect(() => new TextMorph({ element: element as unknown as HTMLElement })).not.toThrow();
  } finally {
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  }

  const hash = new Bun.CryptoHasher("sha256").update(style.textContent).digest("base64");

  expect(style.textContent).not.toBe("");
  expect((await dashboard.send("GET", "/")).headers.get("content-security-policy")).toContain(
    `style-src 'self' 'sha256-${hash}';`,
  );
});

test.each([
  ["theme=dark", '<html data-theme="dark" lang="en">'],
  ["other=1; theme=light", '<html data-theme="light" lang="en">'],
  ['theme="><script>', '<html lang="en">'],
])("the page starts in the colors that the person chose (%s)", async (cookie, page) => {
  await Bun.write(`${host.folder}/pages/index.html`, '<html lang="en">');
  expect(await (await dashboard.send("GET", "/", undefined, { Cookie: cookie })).text()).toBe(page);
});
