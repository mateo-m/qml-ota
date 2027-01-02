import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { and, eq } from "drizzle-orm";

import { AGENT_PATH, READ, STAY, WRITE } from "../../src/access.js";
import { getCallback, readDomain } from "../server/sso.ts";
import { activity, member, oauthConsent, organization, session, sso, ssoLink, user } from "../server/schema.ts";
import {
  ACCOUNT,
  type Browser,
  createDashboard,
  createHost,
  createPicture,
  getCode,
  type Host,
  readJson,
} from "./host.ts";
import { CLIENT, createProvider, type Provider } from "./provider.ts";

const LOCAL = "http://localhost:3000";

const PATH = "/api/organizations/acme/sso";

const DOMAIN = "example.com";

const ADA = { sub: "ada-1", email: "ada@example.com", email_verified: true, name: "Ada" };

const PASSWORD = ACCOUNT.password;

type Settings = {
  callback: string;
  connection: { isProved: boolean; isRequired: boolean; role: string; record: { name: string; value: string } } | null;
};

type Session = {
  status: string;
  user: { name: string; isAdmin: boolean };
  organizations: { slug: string; role: { name: string } }[];
  locked: { slug: string }[];
};

let host: Host;

let provider: Provider;

let dashboard: ReturnType<typeof createDashboard>;

let texts: Map<string, string[]>;

let addresses: Map<string, string>;

let quiet: { mockRestore: () => void };

beforeEach(async () => {
  host = createHost();
  provider = createProvider();
  provider.setPerson(ADA);
  texts = new Map();
  addresses = new Map([["localhost", "127.0.0.1"]]);
  quiet = spyOn(console, "error").mockImplementation(() => {});
  dashboard = createDashboard(host, {
    url: LOCAL,
    channels: [
      { name: "clock", organization: "acme" },
      { name: "weather", organization: "globex" },
    ],
    names: {
      findAddresses: async (name) => {
        const address = addresses.get(name);

        return address ? [{ address, family: 4 }] : [];
      },
      findTexts: async (name) => (texts.get(name) ?? []).map((text) => [text]),
    },
  });
  await dashboard.createAccount();
});

afterEach(async () => {
  quiet.mockRestore();
  await provider.stop();
  await host.close();
});

const save = (values: object = {}, browser: Browser = dashboard.owner, path = PATH) =>
  browser.send("PUT", path, { issuer: provider.issuer, ...CLIENT, domain: DOMAIN, role: "member", ...values });

const readSettings = (browser: Browser = dashboard.owner, path = PATH) => readJson<Settings>(browser.send("GET", path));

const prove = async (browser: Browser = dashboard.owner, path = PATH) => {
  const record = (await readSettings(browser, path)).connection?.record ?? { name: "", value: "" };

  texts.set(record.name, [...(texts.get(record.name) ?? []), record.value]);

  return browser.send("POST", `${path}/proof`);
};

const setUp = async (values: object = {}) => {
  expect((await save(values)).status).toBe(204);
  expect((await prove()).status).toBe(204);
};

const require = (isRequired = true, browser: Browser = dashboard.owner) =>
  browser.send("PUT", `${PATH}/required`, { isRequired });

const start = (browser: Browser, email = ADA.email) => browser.send("POST", "/api/auth/sso/start", { email });

/** Where the provider sends the browser. */
const goToProvider = async (browser: Browser, email = ADA.email) => {
  const { url } = await readJson<{ url: string }>(start(browser, email));

  return provider.authorize(url);
};

const comeBack = async (browser: Browser, { pathname, search }: URL) => {
  const answer = await browser.send("GET", `${pathname}${search}`);

  expect(answer.status).toBe(302);

  return new URL(answer.headers.get("location") ?? "").searchParams.get("sso");
};

const signIn = async (browser: Browser, person: object = {}, email = ADA.email) => {
  provider.setPerson({ ...ADA, ...person });

  return comeBack(browser, await goToProvider(browser, email));
};

const signInWithPassword = (browser: Browser, email: string) =>
  browser.send("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });

const readSession = (browser: Browser) => readJson<Session>(browser.send("GET", "/api/session"));

const getSlugs = async (browser: Browser) => (await readSession(browser)).organizations.map(({ slug }) => slug);

const findUser = (email: string) => dashboard.database.select().from(user).where(eq(user.email, email)).get();

const getAcme = async () => {
  const [acme] = await dashboard.database.select().from(organization).where(eq(organization.slug, "acme"));

  return acme?.id ?? "";
};

const countLinks = () => dashboard.database.select().from(ssoLink).all().length;

const turnOnTwoSteps = async (browser: Browser) => {
  const { totpURI } = await readJson<{ totpURI: string }>(
    browser.send("POST", "/api/auth/two-factor/enable", { password: PASSWORD }),
  );

  await browser.send("POST", "/api/auth/two-factor/verify-totp", { code: getCode(totpURI) });

  return totpURI;
};

/** Ada has an account from before, in both organizations. */
const createAda = async () => {
  const ada = await dashboard.createPerson("member", "ada", "globex");
  const { id } = await readJson<{ id: string }>(dashboard.invite("acme", ADA.email, "member"));

  expect((await ada.send("POST", `/api/invitations/${id}/accept`)).status).toBe(204);

  return ada;
};

const connectAda = async (ada: Browser) => {
  expect(await signIn(ada)).toBe("confirm");
  expect((await ada.send("POST", "/api/auth/sso/link", {})).status).toBe(200);
};

test.each([
  ["example.com", "example.com"],
  ["Mail.Example.COM", "mail.example.com"],
  ["bücher.example", "xn--bcher-kva.example"],
  ["example", null],
  ["localhost", null],
  ["127.0.0.1", null],
  ["example.com/path", null],
  ["example.com:80", null],
  ["octocat@example.com", null],
  ["*.example.com", null],
  ["", null],
])("the domain in %p is %p", (text, domain) => expect(readDomain(text)).toBe(domain));

describe("the settings", () => {
  test("belong to the owners", async () => {
    const admin = await dashboard.createPerson("admin", "admin");

    await setUp();
    for (const answer of [
      await admin.send("GET", PATH),
      await save({}, admin),
      await admin.send("POST", `${PATH}/proof`),
      await require(true, admin),
      await admin.send("DELETE", PATH),
    ]) {
      expect(answer.status).toBe(403);
    }
    expect((await (await dashboard.createPerson("owner", "grace")).send("GET", PATH)).status).toBe(200);
  });

  test("never give the client secret back, and keep it encrypted", async () => {
    await setUp();

    const shown = await (await dashboard.send("GET", PATH)).text();
    const [row] = await dashboard.database.select().from(sso);

    expect(shown).not.toContain(CLIENT.clientSecret);
    expect(shown).not.toContain(row?.clientSecret ?? "?");
    expect(JSON.stringify(row)).not.toContain(CLIENT.clientSecret);
    expect(JSON.parse(shown)).toMatchObject({ callback: `${LOCAL}/api/auth/sso/callback/acme` });
  });

  test("keep the client secret, but do not send it to another provider", async () => {
    await setUp();

    const other = createProvider();

    try {
      expect((await save({ clientSecret: undefined, role: "admin" })).status).toBe(204);
      expect((await readSettings()).connection).toMatchObject({ role: "admin", isProved: true });
      expect((await save({ clientSecret: undefined, issuer: other.issuer })).status).toBe(422);
      expect((await save({ clientSecret: undefined, clientId: "other" })).status).toBe(422);
      expect(other.asked).toEqual([]);
    } finally {
      await other.stop();
    }
  });

  test("make nobody an owner", async () => {
    expect((await save({ role: "owner" })).status).toBe(422);
    expect((await save({ role: "unknown" })).ok).toBe(false);
    expect(await dashboard.database.select().from(sso)).toEqual([]);
  });

  test("follow the name of the role, and keep it from being deleted", async () => {
    const roles = "/api/organizations/acme/roles";

    await dashboard.send("POST", roles, { name: "guest", abilities: [] });

    const people = await readJson<{ roles: { id: string; name: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );
    const id = people.roles.find(({ name }) => name === "guest")?.id ?? "";

    await setUp({ role: "guest" });
    expect((await dashboard.send("PUT", `${roles}/${id}`, { name: "visitor", abilities: [] })).ok).toBe(true);
    expect((await readSettings()).connection?.role).toBe("visitor");
    expect((await dashboard.send("DELETE", `${roles}/${id}`)).status).toBe(409);
    expect(await signIn(dashboard.openBrowser())).toBe("done");
  });

  test.each([
    ["http://example.com", "https"],
    ["https://127.0.0.1", "public internet"],
    ["https://10.0.0.1", "public internet"],
    ["https://169.254.169.254", "public internet"],
    ["https://metadata.google.internal", "public internet"],
    ["https://[::1]", "public internet"],
    ["https://inside.example.net", "public internet"],
    ["https://octocat:password@example.net", "without a user name"],
  ])("refuse the issuer %s", async (issuer, reason) => {
    addresses.set("inside.example.net", "192.168.1.1");

    const answer = await dashboardOnline(issuer);

    expect(answer.status).toBe(422);
    expect((await readJson<{ message: string }>(answer)).message).toContain(reason);
  });

  test.each(["authorization_endpoint", "token_endpoint", "jwks_uri", "userinfo_endpoint"])(
    "refuse a provider that names an address inside the network as its %s",
    async (name) => {
      provider.setAbout({ [name]: "http://192.168.1.1/" });
      expect((await save()).status).toBe(422);
      provider.setAbout({ [name]: "https://169.254.169.254/" });
      expect((await save()).status).toBe(422);
    },
  );

  test("refuse a provider that gives another issuer", async () => {
    provider.setAbout({ issuer: "https://accounts.google.com" });
    expect((await save()).status).toBe(422);
  });

  test("are in the log of the organization", async () => {
    await setUp();
    await save({ role: "admin" });
    await require();
    await require(false);
    await dashboard.send("DELETE", PATH);

    const { entries } = await readJson<{ entries: { action: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/log"),
    );

    expect(
      entries
        .map(({ action }) => action)
        .filter((action) => action.startsWith("sso-"))
        .reverse(),
    ).toEqual(["sso-added", "sso-domain-proved", "sso-changed", "sso-required", "sso-optional", "sso-deleted"]);
  });
});

/** A dashboard on the internet, where localhost is out of reach too. */
const dashboardOnline = async (issuer: string) => {
  const online = createDashboard(host, {
    names: {
      findAddresses: async (name) => [{ address: addresses.get(name) ?? "192.0.2.1", family: 4 }],
      findTexts: async () => [],
    },
  });

  await online.createAccount();

  return online.send("PUT", PATH, { issuer, ...CLIENT, domain: DOMAIN, role: "member" });
};

describe("a domain", () => {
  test("has no effect before its DNS record is there", async () => {
    await save();
    expect((await dashboard.send("POST", `${PATH}/proof`)).status).toBe(422);
    expect((await start(dashboard.openBrowser())).status).toBe(404);
    expect((await require()).status).toBe(409);

    texts.set("_quilm.example.com", ["quilm-verification=wrong"]);
    expect((await dashboard.send("POST", `${PATH}/proof`)).status).toBe(422);
    expect((await readSettings()).connection).toMatchObject({ isProved: false, isRequired: false });
  });

  test("needs a new record after a change", async () => {
    await setUp();
    await require();
    await save({ domain: "example.org" });
    expect((await readSettings()).connection).toMatchObject({ isProved: false, isRequired: false });
    for (const email of [ADA.email, "ada@example.org"]) {
      expect((await start(dashboard.openBrowser(), email)).status).toBe(404);
    }

    // The record from before is not enough to get the old domain back.
    await save();
    expect((await dashboard.send("POST", `${PATH}/proof`)).status).toBe(422);
  });

  test("belongs to one organization, until only the record of another one is there", async () => {
    const path = "/api/organizations/globex/sso";

    await setUp();
    await signIn(dashboard.openBrowser());
    await save({}, dashboard.owner, path);
    expect((await prove(dashboard.owner, path)).status).toBe(409);

    const record = (await readSettings(dashboard.owner, path)).connection?.record;

    texts.set(record?.name ?? "", [record?.value ?? ""]);
    expect((await dashboard.send("POST", `${path}/proof`)).status).toBe(204);
    expect((await readSettings()).connection?.isProved).toBe(false);
    expect(countLinks()).toBe(0);
    expect(dashboard.database.select().from(activity).where(eq(activity.action, "sso-domain-lost")).all()).toHaveLength(
      1,
    );
  });
});

describe("a new person", () => {
  test("joins only this organization, with the role of the settings", async () => {
    const browser = dashboard.openBrowser();

    await setUp();
    expect(await signIn(browser)).toBe("done");
    expect(await readSession(browser)).toMatchObject({
      status: "signed-in",
      user: { name: "Ada", isAdmin: false },
      organizations: [{ slug: "acme", role: { name: "member" } }],
      locked: [],
    });

    const { entries } = await readJson<{ entries: { action: string; detail: string | null }[] }>(
      dashboard.send("GET", "/api/organizations/acme/log"),
    );

    expect(entries[0]).toMatchObject({ action: "joined", detail: "member" });
  });

  test("gets the same account the next time, also with a new email address", async () => {
    await setUp();
    await signIn(dashboard.openBrowser());

    const browser = dashboard.openBrowser();

    expect(await signIn(browser, { email: "ada.l@example.com" })).toBe("done");
    expect((await readSession(browser)).user.name).toBe("Ada");
    expect(dashboard.database.select().from(user).all()).toHaveLength(2);
  });

  test("uses up their invitation, which then gives no second place", async () => {
    await setUp();
    await dashboard.invite("acme", ADA.email, "owner");
    await signIn(dashboard.openBrowser());

    const { invitations } = await readJson<{ invitations: unknown[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );

    expect(invitations).toEqual([]);
    expect((await readSession(await openAda())).organizations[0]?.role.name).toBe("member");
  });

  test("gets their email address from the provider when the token has none", async () => {
    const browser = dashboard.openBrowser();

    await setUp();
    provider.setUserInfo(() => ADA);
    expect(await signIn(browser, { email: undefined })).toBe("done");
    provider.setUserInfo(() => ({ ...ADA, sub: "someone-else" }));
    expect(await signIn(dashboard.openBrowser(), { email: undefined })).toBe("failed");
  });
});

const openAda = async () => {
  const browser = dashboard.openBrowser();

  expect(await signIn(browser)).toBe("done");

  return browser;
};

describe("the answer of the provider", () => {
  const expectRefusal = async (answer: string, person: object = {}) => {
    const browser = dashboard.openBrowser();

    expect(await signIn(browser, person)).toBe(answer);
    expect((await readSession(browser)).status).toBe("signed-out");
    expect(findUser(ADA.email)).toBeUndefined();
  };

  beforeEach(() => setUp());

  test.each([
    { email: "ada@example.org" },
    { email: "ada@sub.example.com" },
    { email: "ada@example.com.example.org" },
    { email: "ada@example.org@example.com" },
    { email: "@example.com" },
    { email: undefined },
    { email: ["ada@example.com"] },
    { email_verified: false },
    { email_verified: "false" },
  ])("does not count for %p", (person) => expectRefusal("email", person));

  test.each(["other key", "client secret", "nothing"] as const)("needs the right signature (%s)", async (kind) => {
    provider.signWith(kind);
    await expectRefusal("failed");
  });

  test.each([
    ["another issuer", { issuer: "https://accounts.google.com" }],
    ["another app", { audience: "other" }],
    ["two apps, without the one that asked", { audience: [CLIENT.clientId, "other"] }],
    ["an earlier time", { seconds: -600 }],
  ])("is refused when it is for %s", async (_, change) => {
    provider.setToken((token) => ({ ...token, ...change }));
    await expectRefusal("failed");
  });

  test.each([{ nonce: "other" }, { nonce: undefined }, { azp: "other" }, { sub: undefined }, { sub: "" }])(
    "is refused with the claims %p",
    async (claims) => {
      provider.setToken((token) => ({ ...token, claims: { ...token.claims, ...claims } }));
      await expectRefusal("failed");
    },
  );

  test("works only in the browser that started, and only once", async () => {
    const [victim, attacker] = [dashboard.openBrowser(), dashboard.openBrowser()];
    const address = await goToProvider(attacker);

    expect(await comeBack(victim, address)).toBe("expired");
    await start(victim);
    expect(await comeBack(victim, address)).toBe("expired");
    expect((await readSession(victim)).status).toBe("signed-out");
    expect(await comeBack(attacker, address)).toBe("done");
    expect(await comeBack(attacker, address)).toBe("expired");
  });

  test("is refused on the address of another organization, and from another issuer", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    expect(await comeBack(browser, new URL(address.href.replace("/acme?", "/globex?")))).toBe("expired");

    const other = await goToProvider(browser);

    other.searchParams.set("iss", "https://accounts.google.com");
    expect(await comeBack(browser, other)).toBe("failed");
  });

  test("is refused when an owner changed the provider in the meantime", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    await save({ clientId: "other" });
    expect(await comeBack(browser, address)).toBe("expired");
  });

  test("can be a refusal, or tell of wrong settings", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    address.searchParams.delete("code");
    address.searchParams.set("error", "access_denied");
    expect(await comeBack(browser, address)).toBe("refused");

    await save({ clientSecret: "wrong" });
    await expectRefusal("setup");
  });

  test("cannot lead the server into its own network later", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    provider.setAbout({ token_endpoint: "https://169.254.169.254/token" });
    expect(await comeBack(browser, address)).toBe("failed");
    expect(provider.asked.some(({ path }) => path === "/token")).toBe(false);
  });
});

describe("someone who has an account", () => {
  test("keeps it until they confirm with their earlier way to sign in", async () => {
    await createAda();
    await setUp();

    const attacker = dashboard.openBrowser();

    // The provider can claim everything about the person, and still gets nothing.
    expect(await signIn(attacker)).toBe("confirm");
    expect((await readSession(attacker)).status).toBe("signed-out");
    expect(countLinks()).toBe(0);
    expect((await attacker.send("POST", "/api/auth/sso/link", {})).status).toBe(401);
    expect(await readJson<object>(attacker.send("GET", "/api/auth/sso/link"))).toEqual({
      organization: "acme",
      email: ADA.email,
    });

    // The account of the attacker is not the one that has to agree.
    await dashboard.createPerson("member", "mallory");
    await signInWithPassword(attacker, "mallory@example.com");
    expect((await attacker.send("POST", "/api/auth/sso/link", {})).status).toBe(403);
    expect(countLinks()).toBe(0);
  });

  test("connects it once, and then gets in without a question", async () => {
    await createAda();
    await setUp();

    const browser = dashboard.openBrowser();

    expect(await signIn(browser)).toBe("confirm");
    await signInWithPassword(browser, ADA.email);
    expect(await readJson<object>(browser.send("POST", "/api/auth/sso/link", {}))).toEqual({ slug: "acme" });
    expect(await getSlugs(browser)).toEqual(["acme", "globex"]);
    expect((await browser.send("POST", "/api/auth/sso/link", {})).status).toBe(410);
    await openAda();
  });

  test("can say no", async () => {
    await createAda();
    await setUp();

    const browser = dashboard.openBrowser();

    await signIn(browser);
    await browser.send("POST", "/api/auth/sso/cancel", {});
    await signInWithPassword(browser, ADA.email);
    expect((await browser.send("POST", "/api/auth/sso/link", {})).status).toBe(410);
  });

  test("is asked for a second person at the provider with the same address too", async () => {
    await setUp();
    await openAda();
    expect(await signIn(dashboard.openBrowser(), { sub: "ada-2" })).toBe("confirm");
  });

  test("is not connected to a second person by someone who is in only with single sign-on", async () => {
    const ada = await createAda();

    await setUp();
    await connectAda(ada);

    const browser = await openAda();

    expect(await signIn(browser, { sub: "ada-2" })).toBe("confirm");
    expect((await browser.send("POST", "/api/auth/sso/link", {})).status).toBe(403);
    expect(countLinks()).toBe(1);
  });

  test("cannot be connected by a server admin who uses the account", async () => {
    const ada = await createAda();

    await setUp();
    await signIn(dashboard.owner);

    const id = findUser(ADA.email)?.id ?? "";

    expect((await dashboard.send("POST", `/api/users/${id}/session`)).ok).toBe(true);
    expect((await dashboard.send("POST", "/api/auth/sso/link", {})).ok).toBe(false);
    expect(countLinks()).toBe(0);
    expect((await readSession(ada)).status).toBe("signed-in");
  });

  test("does not join an organization by a link to the way back of someone else", async () => {
    await createAda();
    await setUp();

    const [victim, attacker] = [dashboard.openBrowser(), dashboard.openBrowser()];

    await signInWithPassword(victim, ADA.email);
    expect(await comeBack(victim, await goToProvider(attacker))).toBe("expired");
    expect((await victim.send("POST", "/api/auth/sso/link", {})).status).toBe(410);
  });
});

describe("a hostile owner, who decides what the provider says,", () => {
  let inside: Browser;

  beforeEach(async () => {
    const ada = await createAda();

    await setUp();
    await connectAda(ada);
    inside = await openAda();
  });

  test("opens no other organization of the person", async () => {
    expect(await getSlugs(inside)).toEqual(["acme"]);
    expect((await inside.send("GET", "/api/channels/weather")).status).toBe(404);
    expect((await inside.send("GET", "/api/organizations/globex/people")).status).toBe(404);
  });

  test("cannot make the account their own", async () => {
    const forbidden = [
      ["POST", "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "another long password" }],
      ["POST", "/api/auth/two-factor/enable", { password: PASSWORD }],
      ["POST", "/api/auth/two-factor/disable", { password: PASSWORD }],
      ["POST", "/api/auth/two-factor/generate-backup-codes", { password: PASSWORD }],
      ["GET", "/api/auth/passkey/generate-register-options"],
      ["POST", "/api/auth/passkey/verify-registration", {}],
      ["POST", "/api/auth/passkey/update-passkey", {}],
      ["POST", "/api/auth/passkey/delete-passkey", {}],
      ["GET", "/api/passkeys"],
      ["DELETE", "/api/account/picture"],
    ] as const;

    for (const [method, path, body] of forbidden) {
      expect({ path, status: (await inside.send(method, path, body)).status }).toEqual({ path, status: 403 });
    }
    expect((await signInWithPassword(dashboard.openBrowser(), ADA.email)).status).toBe(200);
  });

  test("takes no invitation of another organization", async () => {
    await dashboard.send("POST", "/api/organizations", { name: "Initech" });

    const { id } = await readJson<{ id: string }>(dashboard.invite("initech", ADA.email, "member"));

    expect((await inside.send("POST", `/api/invitations/${id}/accept`)).status).toBe(403);
  });

  test("sees nothing of the other organizations in the log and the pictures", async () => {
    expect((await dashboard.send("PUT", "/api/organizations/globex/picture", createPicture())).ok).toBe(true);

    const { organizations } = await readJson<{ organizations: { slug: string; picture: string | null }[] }>(
      dashboard.send("GET", "/api/session"),
    );
    const picture = organizations.find(({ slug }) => slug === "globex")?.picture ?? "";
    const { entries } = await readJson<{ entries: { organization: string | null }[] }>(
      inside.send("GET", "/api/account/log"),
    );

    expect(picture).not.toBe("");
    expect((await inside.send("GET", `/api/pictures/${picture}`)).status).toBe(404);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every(({ organization }) => organization === "acme")).toBe(true);
  });

  test("gets no rights of a server admin", async () => {
    provider.setPerson({ ...ADA, sub: "octocat-1", email: ACCOUNT.email });

    const attacker = dashboard.openBrowser();

    expect(await comeBack(attacker, await goToProvider(attacker, ACCOUNT.email))).toBe("confirm");

    // Also not after the admin connected the account.
    await comeBack(dashboard.owner, await goToProvider(dashboard.owner, ACCOUNT.email));
    expect((await dashboard.send("POST", "/api/auth/sso/link", {})).status).toBe(200);
    expect(await comeBack(attacker, await goToProvider(attacker, ACCOUNT.email))).toBe("done");
    expect(await readSession(attacker)).toMatchObject({
      user: { isAdmin: false },
      organizations: [{ slug: "acme" }],
    });
    for (const path of ["/api/users", "/api/organizations", "/api/log"]) {
      expect((await attacker.send("GET", path)).ok).toBe(false);
    }
  });

  test("gets no more with an app of a server admin", async () => {
    await dashboard.send("POST", "/api/organizations", { name: "Initech" });
    provider.setPerson({ ...ADA, sub: "octocat-1", email: ACCOUNT.email });
    await comeBack(dashboard.owner, await goToProvider(dashboard.owner, ACCOUNT.email));
    await dashboard.send("POST", "/api/auth/sso/link", {});

    const attacker = dashboard.openBrowser();

    await comeBack(attacker, await goToProvider(attacker, ACCOUNT.email));

    const { token } = await connectApp(attacker);

    expect((await askAgent(token)).text).not.toContain("weather");
  });

  test("loses the sessions, links and apps when the provider changes", async () => {
    await connectApp(inside);
    await save({ clientId: "other" });
    expect((await readSession(inside)).status).toBe("signed-out");
    expect(countLinks()).toBe(0);
    expect(await dashboard.database.select().from(oauthConsent)).toEqual([]);
    await save();
    // Ada is in two organizations, so the new provider asks again.
    expect(await signIn(dashboard.openBrowser())).toBe("confirm");
  });
});

const CALLBACK = "http://127.0.0.1:8976/callback";

const registerApp = async (values: object = {}) =>
  (
    await readJson<{ client_id: string }>(
      dashboard.openBrowser().send("POST", "/api/auth/oauth2/register", {
        client_name: "Robot",
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: "none",
        ...values,
      }),
    )
  ).client_id;

const VERIFIER = "v".repeat(64);

const askToConnect = async (clientId: string) => {
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: [READ, WRITE, STAY].join(" "),
    resource: `${LOCAL}${AGENT_PATH}`,
    state: "state",
    code_challenge: Buffer.from(challenge).toString("base64url"),
    code_challenge_method: "S256",
  });
  const answer = await dashboard.openBrowser().send("GET", `/api/auth/oauth2/authorize?${query}`);

  return new URL(answer.headers.get("location") ?? "", LOCAL).search.slice(1);
};

const allow = async (browser: Browser, clientId: string) => {
  const oauth_query = await askToConnect(clientId);
  const { url } = await readJson<{ url: string }>(
    browser.send("POST", "/api/auth/oauth2/consent", { oauth_query, accept: true, scope: [READ, STAY].join(" ") }),
  );

  return new URL(url).searchParams.get("code") ?? "";
};

const tradeCode = async (clientId: string, code: string) => {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: VERIFIER,
    redirect_uri: CALLBACK,
    resource: `${LOCAL}${AGENT_PATH}`,
  }).toString();
  const answer = await dashboard.app.handle(
    new Request(`${LOCAL}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(body.length),
        "X-Forwarded-For": "10.3.0.1",
      },
      body,
    }),
  );

  return (await readJson<{ access_token?: string }>(answer)).access_token;
};

const askAgent = async (token: string | undefined) => {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "list_channels", arguments: {} },
  });
  const answer = await dashboard.app.handle(
    new Request(`${LOCAL}${AGENT_PATH}`, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Content-Length": String(body.length),
        "X-Forwarded-For": "10.3.0.1",
      },
      body,
    }),
  );

  return { status: answer.status, text: await answer.text() };
};

const connectApp = async (browser: Browser, clientId?: string) => {
  const id = clientId ?? (await registerApp());
  const token = await tradeCode(id, await allow(browser, id));

  expect(token).toBeString();

  return { id, token };
};

describe("an app that was connected with single sign-on", () => {
  let inside: Browser;

  let ada: Browser;

  beforeEach(async () => {
    ada = await createAda();
    await setUp();
    await connectAda(ada);
    inside = await openAda();
  });

  test("reaches only this organization", async () => {
    const { token } = await connectApp(inside);
    const { status, text } = await askAgent(token);

    expect(status).toBe(200);
    expect(text).toContain("clock");
    expect(text).not.toContain("weather");
  });

  test("reaches only this organization with the link of an agent too", async () => {
    const id = await registerApp({ grant_types: ["urn:ietf:params:oauth:grant-type:device_code"] });
    const body = new URLSearchParams({ client_id: id, scope: READ, resource: `${LOCAL}${AGENT_PATH}` }).toString();
    const answer = await dashboard.app.handle(
      new Request(`${LOCAL}/api/auth/device/code`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Content-Length": String(body.length),
          "X-Forwarded-For": "10.3.0.1",
        },
        body,
      }),
    );
    const { user_code } = await readJson<{ user_code: string }>(answer);

    expect((await inside.send("POST", `/api/codes/${user_code}`, { access: "read" })).ok).toBe(true);

    const [consent] = await dashboard.database.select().from(oauthConsent);

    expect(consent?.ssoOrganizationId).toBe(await getAcme());
  });

  test("gets nothing more when the person connects the same app the earlier way", async () => {
    const { id, token } = await connectApp(inside);
    const code = await allow(inside, id);
    const whole = await connectApp(ada, id);

    expect((await askAgent(whole.token)).text).toContain("weather");
    expect((await askAgent(token)).status).toBe(401);
    expect(await tradeCode(id, code)).toBeUndefined();
  });

  test("shows and ends only the apps of this organization", async () => {
    const whole = await connectApp(ada);

    expect(await readJson<unknown[]>(inside.send("GET", "/api/apps"))).toEqual([]);

    const [consent] = await dashboard.database.select().from(oauthConsent);

    await inside.send("DELETE", `/api/apps/${consent?.id}`);
    expect((await askAgent(whole.token)).status).toBe(200);
  });
});

describe("the rules of the other ways to sign in", () => {
  test("keep a blocked person out", async () => {
    await setUp();

    const browser = await openAda();

    expect((await dashboard.send("PUT", `/api/users/${findUser(ADA.email)?.id}/block`)).ok).toBe(true);
    expect(await signIn(dashboard.openBrowser())).toBe("blocked");
    expect(await signIn(dashboard.openBrowser(), { sub: "ada-2" })).toBe("blocked");
    expect((await readSession(browser)).status).toBe("signed-out");
  });

  test("ask for the code of the two-step sign-in, and keep the limits of the session", async () => {
    const ada = await createAda();
    const totp = await turnOnTwoSteps(ada);

    await setUp();
    await connectAda(ada);

    const browser = dashboard.openBrowser();
    const sendCode = (code: string) => browser.send("POST", "/api/auth/two-factor/verify-totp", { code });

    expect(await signIn(browser)).toBe("code");
    expect((await readSession(browser)).status).toBe("signed-out");
    expect((await sendCode("000000")).status).toBe(401);
    expect((await sendCode(getCode(totp))).status).toBe(200);
    expect(await getSlugs(browser)).toEqual(["acme"]);
  });

  test("end a two-step sign-in when the provider changes in between", async () => {
    const ada = await createAda();
    const totp = await turnOnTwoSteps(ada);

    await setUp();
    await connectAda(ada);

    const browser = dashboard.openBrowser();

    expect(await signIn(browser)).toBe("code");
    await save({ clientId: "other" });
    expect((await browser.send("POST", "/api/auth/two-factor/verify-totp", { code: getCode(totp) })).ok).toBe(false);
    expect((await readSession(browser)).status).toBe("signed-out");
  });

  test("log the sign-in for the person", async () => {
    await setUp();
    await openAda();

    const id = findUser(ADA.email)?.id ?? "";

    expect(
      dashboard.database
        .select({ detail: activity.detail })
        .from(activity)
        .where(and(eq(activity.userId, id), eq(activity.action, "signed-in")))
        .all(),
    ).toEqual([{ detail: "sso" }]);
  });
});

describe("only single sign-on", () => {
  test("locks the organization for the members, and for nobody else", async () => {
    const ada = await createAda();
    const grace = await dashboard.createPerson("owner", "grace");

    await setUp();
    expect((await require()).status).toBe(204);

    expect(await readSession(ada)).toMatchObject({ organizations: [{ slug: "globex" }], locked: [{ slug: "acme" }] });
    expect((await ada.send("GET", "/api/organizations/acme/people")).status).toBe(403);
    expect((await ada.send("GET", "/api/channels/clock")).ok).toBe(false);
    // An owner gets in, so that a broken provider locks nobody out for good.
    expect(await getSlugs(grace)).toEqual(["acme"]);
    expect(await getSlugs(dashboard.owner)).toEqual(["acme", "globex"]);

    await connectAda(ada);
    expect(await getSlugs(ada)).toEqual(["acme"]);

    await require(false);
    await signInWithPassword(ada, ADA.email);
    expect(await getSlugs(ada)).toEqual(["acme", "globex"]);
  });

  test("counts for the apps of the members too", async () => {
    const ada = await createAda();

    await setUp();

    const { token } = await connectApp(ada);

    expect((await askAgent(token)).text).toContain("acme");
    await require();
    expect((await askAgent(token)).text).not.toContain("acme");
  });

  test("ends with the settings", async () => {
    const ada = await createAda();

    await setUp();
    await require();
    expect((await dashboard.send("DELETE", PATH)).status).toBe(204);
    expect(await getSlugs(ada)).toEqual(["acme", "globex"]);
    expect(await dashboard.database.select().from(sso)).toEqual([]);
  });
});

describe("after a change of the provider", () => {
  test("someone whose account has no other way in gets back", async () => {
    await setUp();
    await openAda();
    await save({ clientId: "other" });
    await save();
    expect(await signIn(dashboard.openBrowser(), { sub: "new-1" })).toBe("done");
    expect(dashboard.database.select().from(user).all()).toHaveLength(2);
  });

  test("a server admin does not get their account back without a word", async () => {
    await setUp();
    await openAda();
    await save({ clientId: "other" });
    await save();
    await dashboard.database.update(user).set({ role: "admin" }).where(eq(user.email, ADA.email));
    expect(await signIn(dashboard.openBrowser(), { sub: "new-1" })).toBe("confirm");
  });

  test("someone who left the organization does not get their account back without a word", async () => {
    await setUp();
    await openAda();
    await save({ clientId: "other" });
    await save();

    const { id } = findUser(ADA.email) ?? { id: "" };
    const [globex] = await dashboard.database.select().from(organization).where(eq(organization.slug, "globex"));

    await dashboard.database
      .insert(member)
      .values({ id: "1", organizationId: globex?.id ?? "", userId: id, role: "member" });
    expect(await signIn(dashboard.openBrowser(), { sub: "new-1" })).toBe("confirm");
  });
});

test("the sessions of a deleted organization end", async () => {
  const path = "/api/organizations/initech/sso";

  await dashboard.send("POST", "/api/organizations", { name: "Initech" });
  await dashboard.createPerson("owner", "grace", "initech");
  await save({}, dashboard.owner, path);
  await prove(dashboard.owner, path);

  const browser = await openAda();

  expect(await getSlugs(browser)).toEqual(["initech"]);
  expect((await dashboard.send("DELETE", "/api/organizations/initech")).status).toBe(204);
  expect(await dashboard.database.select().from(sso)).toEqual([]);
  expect((await readSession(browser)).status).toBe("signed-out");
  expect(
    dashboard.database
      .select()
      .from(session)
      .where(eq(session.userId, findUser(ADA.email)?.id ?? ""))
      .all(),
  ).toEqual([]);
});

test("the address for the provider keeps the name of the organization in one piece", () =>
  expect(getCallback(`${LOCAL}/api/auth`, "a/b c")).toBe(`${LOCAL}/api/auth/sso/callback/a%2Fb%20c`));
