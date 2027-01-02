import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { and, eq, isNotNull } from "drizzle-orm";

import { AGENT_PATH, READ, STAY, WRITE } from "../../src/access.js";
import { getCallback, readDomain } from "../server/sso.ts";
import { selectSameReach, setConsentOrganization } from "../server/apps.ts";
import { createAttempt, createSignInAddress, discover, readPerson, setsAddresses } from "../server/oidc.ts";
import {
  activity,
  deviceCode,
  invitation,
  member,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  organization,
  session,
  sso,
  ssoLink,
  ssoRemoval,
  user,
  verification,
} from "../server/schema.ts";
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

/** What happens while the DNS looks for a record. */
let onLookup: () => Promise<unknown>;

let quiet: { mockRestore: () => void };

/** Better Auth counts the requests of an address for the whole run, so each test has its own. */
let agentAddress = "";

let tests = 0;

beforeEach(async () => {
  host = createHost();
  agentAddress = `10.3.${++tests >> 8}.${tests & 255}`;
  provider = createProvider();
  provider.setPerson(ADA);
  texts = new Map();
  onLookup = async () => undefined;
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
      findTexts: async (name) => {
        const found = (texts.get(name) ?? []).map((text) => [text]);

        await onLookup();

        return found;
      },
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

const startFor = (browser: Browser, organization: string) =>
  browser.send("POST", "/api/auth/sso/start", { organization });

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

const MEMBERS = "/api/organizations/acme/members";

const findMember = async (name: string) => {
  const { members } = await readJson<{ members: { id: string; name: string }[] }>(
    dashboard.send("GET", "/api/organizations/acme/people"),
  );

  return members.find((member) => member.name === name)?.id ?? "";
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

const sendCode = (browser: Browser, code: string) => browser.send("POST", "/api/auth/two-factor/verify-totp", { code });

const readLog = async () => {
  const { entries } = await readJson<{ entries: { action: string }[] }>(
    dashboard.send("GET", "/api/organizations/acme/log"),
  );

  return entries
    .map(({ action }) => action)
    .filter((action) => action.startsWith("sso-"))
    .reverse();
};

/** Does something at the moment before the next row goes into the table. */
const interrupt = (target: object, act: () => void) => {
  const insert = dashboard.database.insert.bind(dashboard.database);

  dashboard.database.insert = (table) => {
    if (Object.is(table, target)) {
      dashboard.database.insert = insert;
      act();
    }

    return insert(table);
  };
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

const TENANT = "1b2c3d4e-0000-4000-8000-0123456789ab";

test.each([
  [`https://login.microsoftonline.com/${TENANT}/v2.0`, true],
  [`https://login.microsoftonline.us/${TENANT}/v2.0`, true],
  ["https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0", false],
  ["https://login.microsoftonline.com/common/v2.0", false],
  [`https://login.microsoftonline.com.example.com/${TENANT}/v2.0`, false],
  [`https://example.com/login.microsoftonline.com/${TENANT}/v2.0`, false],
  ["https://accounts.google.com", false],
])("only the admins set the addresses of %s: %p", (issuer, answer) => expect(setsAddresses(issuer)).toBe(answer));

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
    expect(await readLog()).toEqual([
      "sso-added",
      "sso-domain-proved",
      "sso-changed",
      "sso-required",
      "sso-optional",
      "sso-deleted",
    ]);
  });
});

describe("two changes of the settings at the same moment", () => {
  const readRow = async () => {
    const [row] = await dashboard.database.select().from(sso);

    return row;
  };

  /** Saves the values, while the other change happens between the start and the end of it. */
  const saveDuring = async (values: object, change: () => Promise<unknown>, browser = dashboard.owner) => {
    const { arrival, release } = provider.hold("/.well-known/openid-configuration");
    const saved = save(values, browser);

    await arrival;
    await change();
    release();

    return saved;
  };

  test("do not verify a domain that nobody proved", async () => {
    await save({ domain: "victim.example" });

    const answer = await saveDuring({ domain: "victim.example" }, async () => {
      await save({ domain: "evil.example" });
      expect((await prove()).status).toBe(204);
    });

    expect(answer.status).toBe(409);
    expect(await readRow()).toMatchObject({ domain: "evil.example", provedDomain: "evil.example" });
  });

  test("do not send the client secret of one provider to another one", async () => {
    await setUp();

    const other = createProvider();

    try {
      const answer = await saveDuring({ clientSecret: "another secret" }, () => save({ issuer: other.issuer }));

      expect(answer.status).toBe(409);
      expect((await readRow())?.issuer).toBe(other.issuer);
    } finally {
      await other.stop();
    }
  });

  test.each([
    ["the client secret", () => save({ clientSecret: "another secret" })],
    ["who has to use it", () => require()],
    ["everything", () => dashboard.send("DELETE", PATH)],
  ])("do not undo a change of %s", async (_, change) => {
    await setUp();
    expect((await saveDuring({ domain: "example.org" }, change)).status).toBe(409);
    expect((await readRow())?.domain).not.toBe("example.org");
  });

  test("do not undo a change of the domain", async () => {
    await setUp();

    const answer = await saveDuring({ role: "admin", clientSecret: undefined }, () =>
      save({ domain: "example.org", clientSecret: undefined }),
    );

    expect(answer.status).toBe(409);
    expect(await readRow()).toMatchObject({ domain: "example.org", role: "member" });
  });

  test("add only one provider, and end no sign-in for the one that came too late", async () => {
    const answer = await saveDuring({ role: "admin" }, async () => {
      await setUp();
      await openAda();
    });

    expect(answer.status).toBe(409);
    expect((await readRow())?.role).toBe("member");
    expect(countLinks()).toBe(1);
  });

  test("do not verify a domain that an owner changed in the meantime", async () => {
    await save();
    onLookup = async () => {
      onLookup = async () => undefined;
      await save({ domain: "example.org" });
    };
    expect((await prove()).status).toBe(409);
    expect((await readRow())?.provedDomain).toBeNull();
    expect(await readLog()).not.toContain("sso-domain-proved");
  });

  test.each([
    ["is no owner any more", (id: string) => dashboard.send("PUT", `${MEMBERS}/${id}/role`, { role: "member" })],
    ["is not in the organization any more", (id: string) => dashboard.send("DELETE", `${MEMBERS}/${id}`)],
  ])("do nothing for someone who %s", async (_, change) => {
    const grace = await dashboard.createPerson("owner", "grace");
    const id = await findMember("grace");

    await save({}, grace);
    onLookup = async () => {
      onLookup = async () => undefined;
      expect((await change(id)).status).toBe(204);
    };
    expect((await prove(grace)).status).toBe(409);
    expect((await readRow())?.provedDomain).toBeNull();

    const heidi = await dashboard.createPerson("owner", "heidi");
    const other = await findMember("heidi");
    const answer = await saveDuring({ role: "admin" }, () => change(other), heidi);

    expect(answer.status).toBe(409);
    expect((await readRow())?.role).toBe("member");
  });

  test("do not give a role that someone deletes", async () => {
    await dashboard.send("POST", "/api/organizations/acme/roles", { name: "guest", abilities: [] });

    const { roles } = await readJson<{ roles: { id: string; name: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );
    const id = roles.find(({ name }) => name === "guest")?.id ?? "";
    const answer = await saveDuring({ role: "guest" }, async () => {
      expect((await dashboard.send("DELETE", `/api/organizations/acme/roles/${id}`)).ok).toBe(true);
    });

    expect(answer.status).toBe(409);
    expect(await readRow()).toBeUndefined();
  });

  test("give a new person no role that an owner just took back", async () => {
    await setUp({ role: "admin" });

    const browser = dashboard.openBrowser();

    interrupt(ssoLink, () => dashboard.database.update(sso).set({ role: "member" }).run());
    expect(await signIn(browser)).toBe("expired");
    expect(findUser(ADA.email)).toBeUndefined();
    await signIn(browser);
    expect((await readSession(browser)).organizations).toMatchObject([{ role: { name: "member" } }]);
  });

  test("do not take a domain from an organization that verified it in the meantime", async () => {
    const path = "/api/organizations/globex/sso";

    await save();
    await save({}, dashboard.owner, path);
    onLookup = async () => {
      onLookup = async () => undefined;
      expect((await prove()).status).toBe(204);
    };
    expect((await prove(dashboard.owner, path)).status).toBe(409);
    expect((await readSettings()).connection?.isProved).toBe(true);
    expect((await readSettings(dashboard.owner, path)).connection?.isProved).toBe(false);
  });

  test("let only the people of the verified domain in", async () => {
    await setUp();
    await dashboard.database.update(sso).set({ domain: "example.org" });
    expect(await signIn(dashboard.openBrowser(), { email: "ada@example.org" })).toBe("email");
    expect(await signIn(dashboard.openBrowser())).toBe("done");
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
    expect(await readLog()).toEqual(["sso-added", "sso-domain-proved", "sso-required", "sso-changed", "sso-optional"]);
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
    expect(dashboard.database.select().from(session).where(isNotNull(session.ssoOrganizationId)).all()).toEqual([]);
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

  test("gets the role of their invitation, which then gives no second place", async () => {
    await setUp();
    await dashboard.invite("acme", ADA.email, "owner");
    await signIn(dashboard.openBrowser());

    const { entries } = await readJson<{ entries: { action: string }[] }>(
      dashboard.send("GET", "/api/organizations/acme/log"),
    );

    const { invitations } = await readJson<{ invitations: unknown[] }>(
      dashboard.send("GET", "/api/organizations/acme/people"),
    );

    expect(invitations).toEqual([]);
    expect(entries[0]).toMatchObject({ action: "joined", detail: "owner" });
    expect((await readSession(await openAda())).organizations.map(({ role }) => role.name)).toEqual(["owner"]);
  });

  test("gets no role of an invitation that an admin cancels at the same moment", async () => {
    await setUp();
    await dashboard.invite("acme", ADA.email, "owner");

    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    interrupt(ssoLink, () => dashboard.database.update(invitation).set({ status: "canceled" }).run());
    expect(await comeBack(browser, address)).toBe("expired");
    expect(findUser(ADA.email)).toBeUndefined();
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

test("someone is still known by their name at the provider when only the domain changes", async () => {
  await setUp();

  const browser = await openAda();

  await save({ domain: "example.org" });
  await prove();
  expect((await readSession(browser)).status).toBe("signed-out");
  expect(await signIn(dashboard.openBrowser(), { email: "ada@example.org" }, "ada@example.org")).toBe("done");
  expect(findUser("ada@example.org")).toBeUndefined();
});

describe("someone whom an admin removed", () => {
  const remove = async () =>
    expect((await dashboard.send("DELETE", `${MEMBERS}/${await findMember("Ada")}`)).status).toBe(204);

  const deleteAccount = async () =>
    expect((await dashboard.send("DELETE", `/api/users/${findUser(ADA.email)?.id}`)).status).toBe(204);

  beforeEach(async () => {
    await setUp();
    await openAda();
  });

  test.each([
    ["the organization, with the same address", remove, { sub: "ada-2" }],
    ["the organization, with another address", remove, { email: "ada.l@example.com" }],
    ["the server, with the same address", deleteAccount, { sub: "ada-2" }],
    ["the server, with another address", deleteAccount, { email: "ada.l@example.com" }],
  ])("from %s does not get in again", async (_, leave, person) => {
    await leave();

    const browser = dashboard.openBrowser();

    expect(await signIn(browser, person)).toBe("removed");
    expect((await readSession(browser)).status).toBe("signed-out");
    expect(countLinks()).toBe(0);
  });

  test("gets in again with an invitation, and stays in", async () => {
    await remove();
    await dashboard.invite("acme", ADA.email, "member");
    await openAda();
    await openAda();
    expect(await getSlugs(await openAda())).toEqual(["acme"]);
  });

  test("gets in with the provider after they accept an invitation", async () => {
    await remove();
    await dashboard.createPerson("member", "ada");
    expect(await signIn(dashboard.openBrowser())).toBe("confirm");
  });

  test("does not get in while the admin removes them", async () => {
    const acme = await getAcme();
    const other = dashboard.openBrowser();

    provider.setPerson({ ...ADA, sub: "grace-1", email: "grace@example.com" });

    const address = await goToProvider(other);

    interrupt(ssoLink, () =>
      dashboard.database
        .insert(ssoRemoval)
        .values({ organizationId: acme, email: "grace@example.com", subject: "" })
        .run(),
    );
    expect(await comeBack(other, address)).toBe("expired");
    expect(findUser("grace@example.com")).toBeUndefined();
  });

  test("is known only by their address after a change of the provider", async () => {
    await remove();
    await save({ clientId: "other" });
    expect(dashboard.database.select().from(ssoRemoval).all()).toMatchObject([
      { email: ADA.email, providerEmail: "", subject: "" },
      { email: ADA.email, providerEmail: ADA.email, subject: "" },
    ]);
  });

  test("is still known by their name there when only the domain changes", async () => {
    await remove();
    await save({ domain: "example.org" });
    await prove();

    const person = { email: "ada@example.org" };

    expect(await signIn(dashboard.openBrowser(), person, person.email)).toBe("removed");
  });

  describe("with another address at the provider than here", () => {
    beforeEach(async () => {
      await dashboard.database.update(user).set({ email: "ada@example.net" }).where(eq(user.email, ADA.email));
    });

    test.each([
      ["the organization", remove],
      [
        "the server",
        async () => void (await dashboard.send("DELETE", `/api/users/${findUser("ada@example.net")?.id}`)),
      ],
    ])("does not get in again after a change of the provider, when they left %s", async (_, leave) => {
      await leave();
      await save({ clientId: "other" });
      await save();
      expect(await signIn(dashboard.openBrowser(), { sub: "ada-2" })).toBe("removed");
    });

    test("gets in again with an invitation to the address there", async () => {
      await remove();
      await dashboard.invite("acme", ADA.email, "member");
      await openAda();
      expect(await getSlugs(await openAda())).toEqual(["acme"]);
    });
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
    { email: "ada@ex%61mple.com" },
    { email: undefined },
    { email: ["ada@example.com"] },
    { email_verified: false },
    { email_verified: "false" },
    { email_verified: "False" },
    { email_verified: "no" },
    { email_verified: 0 },
    { email_verified: null },
    { email_verified: undefined },
  ])("does not count for %p", (person) => expectRefusal("email", person));

  test("does not count when either part of it says that nobody verified the address", async () => {
    provider.setUserInfo(() => ({ sub: ADA.sub, email: ADA.email }));
    await expectRefusal("email", { email: undefined, email_verified: false });
    provider.setUserInfo(() => ({ sub: ADA.sub, email: ADA.email, email_verified: false }));
    await expectRefusal("email", { email: undefined });
  });

  test("comes after a login that is encoded as OAuth says", async () => {
    await setUp();
    await signIn(dashboard.openBrowser());

    const login = provider.asked.flatMap(({ headers }) => headers.get("authorization") ?? []);

    expect(login).toEqual([`Basic ${btoa("quilm:the+secret+of+the+provider")}`]);
  });

  test("can say with a text that the address is verified", async () => {
    expect(await signIn(dashboard.openBrowser(), { email_verified: "true" })).toBe("done");
  });

  test.each(["other key", "other algorithm", "client secret", "nothing"] as const)(
    "needs the right signature (%s)",
    async (kind) => {
      provider.signWith(kind);
      await expectRefusal("failed");
    },
  );

  test("can come from a provider that gives its keys no names", async () => {
    provider.hideNames();
    expect(await signIn(dashboard.openBrowser())).toBe("done");
    provider.signWith("nameless key");
    expect(await signIn(dashboard.openBrowser())).toBe("failed");
  });

  test("counts only for a while", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    setSystemTime(Date.now() + 11 * 60 * 1000);
    try {
      expect(await comeBack(browser, address)).toBe("expired");
    } finally {
      setSystemTime();
    }
  });

  test.each([
    ["another provider", () => save({ clientId: "other" })],
    ["no provider", () => dashboard.send("DELETE", PATH)],
  ])("does nothing when there is %s before it is checked", async (_, change) => {
    const browser = dashboard.openBrowser();
    const { arrival, release } = provider.hold("/token");
    const answer = signIn(browser);

    await arrival;
    expect((await change()).status).toBe(204);
    release();
    expect(await answer).toBe("expired");
    expect(countLinks()).toBe(0);
    expect(findUser(ADA.email)).toBeUndefined();
    expect((await readSession(browser)).status).toBe("signed-out");
  });

  test("opens no session for a provider that is gone by then", async () => {
    const browser = dashboard.openBrowser();

    interrupt(session, () => dashboard.database.delete(sso).run());
    expect(await signIn(browser)).toBe("expired");
    expect((await readSession(browser)).status).toBe("signed-out");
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

  test.each([429, 500, 503])("does not blame the settings when the provider answers with %p", async (status) => {
    provider.break("/token", status);
    await expectRefusal("failed");
  });

  test("cannot lead the server into its own network later", async () => {
    const browser = dashboard.openBrowser();
    const address = await goToProvider(browser);

    provider.setAbout({ token_endpoint: "https://169.254.169.254/token" });
    expect(await comeBack(browser, address)).toBe("failed");
    expect(provider.asked.some(({ path }) => path === "/token")).toBe(false);
  });
});

test.each([
  [undefined, false],
  ["example.com", true],
])("an address from Google counts only when it is of an organization (%p)", async (hd, isVerified) => {
  const redirect = `${LOCAL}/callback`;
  const attempt = createAttempt();
  const about = await discover(dashboard.outside, provider.issuer);
  const address = await createSignInAddress(about, CLIENT.clientId, attempt, redirect, ADA.email);
  const issuer = "https://accounts.google.com";

  provider.setPerson({ ...ADA, hd });
  provider.setToken((token) => ({ ...token, issuer }));

  const code = provider.authorize(address).searchParams.get("code") ?? "";

  expect(await readPerson(dashboard.outside, about, { ...CLIENT, issuer }, attempt, redirect, code)).toMatchObject({
    email: ADA.email,
    isVerified,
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

  test("has one place when they join another way at the same moment", async () => {
    const ada = await dashboard.createPerson("member", "ada", "globex");

    await setUp();

    const organizationId = await getAcme();
    const userId = findUser(ADA.email)?.id ?? "";

    expect(await signIn(ada)).toBe("confirm");
    interrupt(ssoLink, () =>
      dashboard.database.insert(member).values({ id: "1", organizationId, userId, role: "admin" }).run(),
    );
    expect((await ada.send("POST", "/api/auth/sso/link", {})).status).toBe(200);
    expect(
      dashboard.database
        .select({ role: member.role })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        .all(),
    ).toEqual([{ role: "admin" }]);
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

  test("shares one person at the provider with nobody", async () => {
    const bob = await dashboard.createPerson("member", "bob");

    await setUp();

    const { url } = await readJson<{ url: string }>(startFor(bob, "acme"));

    expect(await comeBack(bob, provider.authorize(url))).toBe("confirm");
    await openAda();
    expect((await bob.send("POST", "/api/auth/sso/link", {})).status).toBe(410);
    expect(countLinks()).toBe(1);
  });

  test("keeps all rights of a server admin after they connect it", async () => {
    const ada = await createAda();

    await dashboard.database.update(user).set({ role: "admin" }).where(eq(user.email, ADA.email));
    await setUp();
    await require();
    await connectAda(ada);
    expect(await readSession(ada)).toMatchObject({
      user: { isAdmin: true },
      organizations: [{ slug: "acme" }, { slug: "globex" }],
    });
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

  test("keeps no session of the owner who changes the provider, except the one they use", async () => {
    provider.setPerson({ ...ADA, sub: "octocat-1", email: ACCOUNT.email });
    await comeBack(dashboard.owner, await goToProvider(dashboard.owner, ACCOUNT.email));
    await dashboard.send("POST", "/api/auth/sso/link", {});

    const attacker = dashboard.openBrowser();

    expect(await comeBack(attacker, await goToProvider(attacker, ACCOUNT.email))).toBe("done");
    await save({ clientId: "other" });
    expect((await readSession(attacker)).status).toBe("signed-out");
    expect((await readSession(dashboard.owner)).status).toBe("signed-in");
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

const askForToken = async (clientId: string, values: Record<string, string>) => {
  const body = new URLSearchParams({
    client_id: clientId,
    resource: `${LOCAL}${AGENT_PATH}`,
    ...values,
  }).toString();
  const answer = await dashboard.app.handle(
    new Request(`${LOCAL}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(body.length),
        "X-Forwarded-For": agentAddress,
      },
      body,
    }),
  );

  return readJson<{ access_token?: string; refresh_token?: string }>(answer);
};

const tradeCode = (clientId: string, code: string) =>
  askForToken(clientId, {
    grant_type: "authorization_code",
    code,
    code_verifier: VERIFIER,
    redirect_uri: CALLBACK,
  });

const renew = (clientId: string, token: string | undefined) =>
  askForToken(clientId, { grant_type: "refresh_token", refresh_token: token ?? "" });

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
        "X-Forwarded-For": agentAddress,
      },
      body,
    }),
  );

  return { status: answer.status, text: await answer.text() };
};

const connectApp = async (browser: Browser, clientId?: string) => {
  const id = clientId ?? (await registerApp());
  const { access_token: token, refresh_token: next } = await tradeCode(id, await allow(browser, id));

  expect(token).toBeString();
  expect(next).toBeString();

  return { id, token, next };
};

/** The code in the link that an agent shows. */
const askForCode = async (clientId: string) => {
  const body = new URLSearchParams({ client_id: clientId, scope: READ, resource: `${LOCAL}${AGENT_PATH}` }).toString();
  const answer = await dashboard.app.handle(
    new Request(`${LOCAL}/api/auth/device/code`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": String(body.length),
        "X-Forwarded-For": agentAddress,
      },
      body,
    }),
  );

  return (await readJson<{ user_code: string }>(answer)).user_code;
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
    const code = await askForCode(id);

    expect((await inside.send("POST", `/api/codes/${code}`, { access: "read" })).ok).toBe(true);

    const [consent] = await dashboard.database.select().from(oauthConsent);

    expect(consent?.ssoOrganizationId).toBe(await getAcme());
  });

  test.each([
    ["says no", { accept: false }],
    ["sends something that is no request", { accept: true, oauth_query: "client_id=other" }],
  ])("keeps what it opens when the person %s", async (_, values) => {
    const { id, token } = await connectApp(ada);
    const code = await allow(ada, id);
    const oauth_query = await askToConnect(id);

    await inside.send("POST", "/api/auth/oauth2/consent", { oauth_query, scope: READ, ...values });
    expect((await askAgent(token)).text).toContain("weather");
    expect((await tradeCode(id, code)).access_token).toBeString();

    const [consent] = await dashboard.database.select().from(oauthConsent);

    expect(consent?.ssoOrganizationId).toBeNull();
  });

  test("gets nothing from an earlier link when the person connects the same app again", async () => {
    const id = await registerApp({
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
    });
    const code = await askForCode(id);

    expect((await inside.send("POST", `/api/codes/${code}`, { access: "read" })).ok).toBe(true);
    await connectApp(ada, id);
    expect(await dashboard.database.select().from(deviceCode)).toEqual([]);
  });

  test("gets nothing more when the person connects the same app the earlier way", async () => {
    const { id, token, next } = await connectApp(inside);
    const code = await allow(inside, id);
    const whole = await connectApp(ada, id);

    expect((await askAgent(whole.token)).text).toContain("weather");
    expect((await askAgent(token)).status).toBe(401);
    expect((await tradeCode(id, code)).access_token).toBeUndefined();
    expect((await renew(id, next)).access_token).toBeUndefined();
  });

  test("gets nothing more after another provider and the earlier way", async () => {
    const { id, next } = await connectApp(inside);

    expect((await renew(id, next)).access_token).toBeString();
    await save({ clientId: "other" });
    for (const table of [oauthAccessToken, oauthRefreshToken]) {
      expect(await dashboard.database.select().from(table)).toEqual([]);
    }
    await connectApp(ada, id);
    expect((await renew(id, next)).access_token).toBeUndefined();
  });

  test("gets nothing more from a token that was left behind", async () => {
    const { id, next } = await connectApp(inside);

    await dashboard.database.delete(oauthConsent);
    await connectApp(ada, id);
    expect((await renew(id, next)).access_token).toBeUndefined();
  });

  test("gets nothing more from a token after the person ended the connection and connects the app again", async () => {
    const { id, token } = await connectApp(inside);
    const [consent] = await dashboard.database.select().from(oauthConsent);

    expect((await askAgent(token)).status).toBe(200);
    expect((await inside.send("DELETE", `/api/apps/${consent?.id}`)).ok).toBe(true);

    const next = await connectApp(inside, id);

    expect((await askAgent(next.token)).status).toBe(200);
    expect((await askAgent(token)).status).toBe(401);
  });

  test("keeps its code when a later consent fails", async () => {
    const { id } = await connectApp(inside);
    const code = await allow(inside, id);
    const query = new URLSearchParams(await askToConnect(id));

    query.set("state", "changed");
    expect(
      (await inside.send("POST", "/api/auth/oauth2/consent", { oauth_query: query.toString(), accept: true })).ok,
    ).toBe(false);
    expect((await tradeCode(id, code)).access_token).toBeString();
  });

  test("gets nothing from a code that it kept when the person connects the app again", async () => {
    const { id } = await connectApp(inside);
    const code = await allow(inside, id);
    const [consent] = await dashboard.database.select().from(oauthConsent);

    await inside.send("DELETE", `/api/apps/${consent?.id}`);
    expect(await dashboard.database.select().from(verification)).toEqual([]);
    await connectApp(inside, id);
    expect((await tradeCode(id, code)).access_token).toBeUndefined();

    const [first, second] = [await allow(inside, id), await allow(inside, id)];

    expect((await tradeCode(id, first)).access_token).toBeUndefined();
    expect((await tradeCode(id, second)).access_token).toBeString();
  });

  test("keeps its token when the person connects it again", async () => {
    const { id, token } = await connectApp(inside);

    await connectApp(inside, id);
    expect((await askAgent(token)).status).toBe(200);
  });

  test("keeps its token when the person connects it again with the link of an agent", async () => {
    const id = await registerApp({
      grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"],
    });
    const { token } = await connectApp(inside, id);

    await inside.send("POST", `/api/codes/${await askForCode(id)}`, { access: "read" });
    expect((await askAgent(token)).status).toBe(200);
  });

  test("becomes another connection only when what it opens is different by then", async () => {
    const { id: clientId } = await connectApp(inside);
    const viewer = { id: findUser(ADA.email)?.id ?? "", ssoOrganizationId: await getAcme() };
    const read = () => selectSameReach(dashboard.database, clientId, viewer).get()?.id;
    const before = read();

    setConsentOrganization(dashboard.database, clientId, viewer, true).run();
    expect(read()).toBe(before);
    dashboard.database.update(oauthConsent).set({ ssoOrganizationId: null }).run();
    setConsentOrganization(dashboard.database, clientId, viewer, true).run();
    expect(read()).toBeString();
    expect(read()).not.toBe(before);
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

    expect(await signIn(browser)).toBe("code");
    expect((await readSession(browser)).status).toBe("signed-out");
    expect((await sendCode(browser, "000000")).status).toBe(401);
    expect((await sendCode(browser, getCode(totp))).status).toBe(200);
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
    expect((await sendCode(browser, getCode(totp))).ok).toBe(false);
    expect((await readSession(browser)).status).toBe("signed-out");
  });

  test("end a two-step sign-in when the provider goes at the same moment", async () => {
    const ada = await createAda();
    const totp = await turnOnTwoSteps(ada);

    await setUp();
    await connectAda(ada);

    const browser = dashboard.openBrowser();

    expect(await signIn(browser)).toBe("code");
    interrupt(session, () => dashboard.database.delete(sso).run());
    await sendCode(browser, getCode(totp));
    expect((await readSession(browser)).status).toBe("signed-out");
  });

  describe("with a session that is open", () => {
    let ada: Browser;

    let totp: string;

    beforeEach(async () => {
      ada = await createAda();
      totp = await turnOnTwoSteps(ada);
      await setUp();
      await connectAda(ada);
      await require();
      expect(await getSlugs(ada)).toEqual(["globex"]);
    });

    test("ask for the code too, and keep the session until it is right", async () => {
      expect(await signIn(ada)).toBe("code");
      expect((await sendCode(ada, "000000")).status).toBe(401);
      expect(await getSlugs(ada)).toEqual(["globex"]);
      expect((await sendCode(ada, getCode(totp))).status).toBe(200);
      expect(await getSlugs(ada)).toEqual(["acme"]);
    });

    test("count the wrong codes", async () => {
      await signIn(ada);
      for (let attempt = 0; attempt < 5; attempt++) expect((await sendCode(ada, "000000")).status).toBe(401);
      expect((await sendCode(ada, getCode(totp))).ok).toBe(false);
      expect(await getSlugs(ada)).toEqual(["globex"]);
    });

    test("open the account of the person who came back, not the one from before", async () => {
      const { owner } = dashboard;

      expect(await signIn(owner)).toBe("code");
      expect((await readSession(owner)).user.name).toBe("octocat");
      expect((await sendCode(owner, getCode(totp))).status).toBe(200);
      expect(await readSession(owner)).toMatchObject({ user: { name: "ada" }, organizations: [{ slug: "acme" }] });
    });

    test("do not take the code that turns on the two-step sign-in of another account", async () => {
      const bob = await dashboard.createPerson("member", "bob");

      expect(await signIn(bob)).toBe("code");
      await turnOnTwoSteps(bob);
      expect(await readJson<object>(bob.send("GET", "/api/session"))).toMatchObject({
        user: { name: "bob", hasTwoSteps: true },
      });
    });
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

  test("opens for a member whose address has another domain, with the account they have", async () => {
    const bob = await dashboard.createPerson("member", "bob");

    await dashboard.database.update(user).set({ email: "bob@example.net" }).where(eq(user.email, "bob@example.com"));
    await setUp();
    await require();
    expect((await start(bob, "bob@example.net")).status).toBe(404);

    const { url } = await readJson<{ url: string }>(startFor(bob, "acme"));

    expect(new URL(url).searchParams.has("login_hint")).toBe(false);
    provider.setPerson({ ...ADA, sub: "bob-1", email: "bob@example.com" });
    expect(await comeBack(bob, provider.authorize(url))).toBe("confirm");
    expect((await bob.send("POST", "/api/auth/sso/link", {})).status).toBe(200);
    expect(await getSlugs(bob)).toEqual(["acme"]);

    const browser = dashboard.openBrowser();

    expect(await signIn(browser, { sub: "bob-1", email: "bob@example.com" }, "bob@example.com")).toBe("done");
    expect((await readSession(browser)).user.name).toBe("bob");
    expect(dashboard.database.select().from(user).all()).toHaveLength(2);
  });

  test.each([
    ["the organization", `${MEMBERS}/`, "removed"],
    ["the server", "/api/users/", "expired"],
  ])("makes no second account for a member who leaves %s on the way", async (_, path, answer) => {
    const ada = await createAda();

    await dashboard.database.update(user).set({ email: "ada@example.net" }).where(eq(user.email, ADA.email));
    await setUp();

    const { url } = await readJson<{ url: string }>(startFor(ada, "acme"));
    const id = path.startsWith(MEMBERS) ? await findMember("ada") : findUser("ada@example.net")?.id;

    expect((await dashboard.send("DELETE", `${path}${id}`)).status).toBe(204);
    provider.setPerson(ADA);
    expect(await comeBack(ada, provider.authorize(url))).toBe(answer);
    expect(findUser(ADA.email)).toBeUndefined();
  });

  test("tells only the members that an organization has it", async () => {
    const mallory = await dashboard.createPerson("member", "mallory", "globex");

    await setUp();
    for (const browser of [mallory, dashboard.openBrowser()]) {
      for (const slug of ["acme", "unknown"]) expect((await startFor(browser, slug)).status).toBe(404);
    }
  });

  test("tells a session of one organization nothing about the others of the person", async () => {
    const ada = await createAda();
    const other = "/api/organizations/globex/sso";

    await setUp();
    expect((await save({ domain: "example.org" }, dashboard.owner, other)).status).toBe(204);
    expect((await prove(dashboard.owner, other)).status).toBe(204);
    await connectAda(ada);
    expect((await startFor(ada, "globex")).status).toBe(200);

    const inside = await openAda();

    expect((await startFor(inside, "acme")).status).toBe(200);
    expect((await startFor(inside, "globex")).status).toBe(404);
  });

  test("hides the pictures of the people, but not the one of the organization", async () => {
    const ada = await createAda();
    const bob = await dashboard.createPerson("member", "bob");
    const pictures = [
      await readJson<{ id: string }>(bob.send("PUT", "/api/account/picture", createPicture())),
      await readJson<{ id: string }>(dashboard.send("PUT", "/api/organizations/acme/picture", createPicture())),
    ];
    const readStatuses = () =>
      Promise.all(pictures.map(async ({ id }) => (await ada.send("GET", `/api/pictures/${id}`)).status));

    await setUp();
    expect(await readStatuses()).toEqual([200, 200]);
    await require();
    expect(await readStatuses()).toEqual([404, 200]);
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

  test("only one of two people with the same address gets the account", async () => {
    await setUp();
    await openAda();
    await save({ clientId: "other" });
    await save();

    const organizationId = await getAcme();
    const userId = findUser(ADA.email)?.id ?? "";

    interrupt(ssoLink, () =>
      dashboard.database.insert(ssoLink).values({ organizationId, subject: "first-1", userId, email: ADA.email }).run(),
    );
    expect(await signIn(dashboard.openBrowser(), { sub: "second-1" })).toBe("expired");
    expect(dashboard.database.select({ subject: ssoLink.subject }).from(ssoLink).all()).toEqual([
      { subject: "first-1" },
    ]);
    expect(await signIn(dashboard.openBrowser(), { sub: "second-1" })).toBe("confirm");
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

test("nothing that the provider of a deleted organization opened stays for someone who is in another one", async () => {
  const path = "/api/organizations/initech/sso";

  await dashboard.send("POST", "/api/organizations", { name: "Initech" });

  const ada = await dashboard.createPerson("owner", "ada", "initech");
  const { id } = await readJson<{ id: string }>(dashboard.invite("globex", ADA.email, "member"));

  await ada.send("POST", `/api/invitations/${id}/accept`);
  await save({}, dashboard.owner, path);
  await prove(dashboard.owner, path);
  await connectAda(ada);

  const inside = await openAda();

  await connectApp(inside);
  expect((await dashboard.send("DELETE", "/api/organizations/initech")).status).toBe(204);
  expect(await getSlugs(ada)).toEqual(["globex"]);
  expect((await readSession(inside)).status).toBe("signed-out");
  for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent]) {
    expect(await dashboard.database.select().from(table)).toEqual([]);
  }
});

test("the address for the provider keeps the name of the organization in one piece", () =>
  expect(getCallback(`${LOCAL}/api/auth`, "a/b c")).toBe(`${LOCAL}/api/auth/sso/callback/a%2Fb%20c`));
