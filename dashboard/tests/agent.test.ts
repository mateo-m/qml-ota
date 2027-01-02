import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  Client,
  type OAuthClientInformationMixed,
  type OAuthClientProvider,
  type OAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

import { oauthClient } from "../server/schema.ts";
import { READ, STAY, WRITE } from "../../src/access.js";
import {
  ACCOUNT,
  type Browser,
  createDashboard,
  createFiles,
  createHost,
  type Host,
  ORIGIN,
  readJson,
} from "./host.ts";

const ADDRESS = "https://dashboard.example.org/mcp";

const CALLBACK = "http://localhost:33418/callback";

type Entry = Readonly<Record<"action" | "subject" | "person" | "app" | "detail", string | null>>;

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

let clients: Client[];

beforeEach(async () => {
  host = createHost();
  dashboard = createDashboard(host);
  clients = [];
  await dashboard.createAccount();
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await host.close();
});

let agents = 0;

/** An app like Claude, which has its own address and no cookies. */
const createAgent = () => {
  // Better Auth counts the requests of an address for the whole process, and the tests share it.
  const address = `10.1.0.${agents++}`;
  const sent: Request[] = [];
  const saved: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; page?: URL } = {};

  const send = (url: string | URL, init?: RequestInit) => {
    const request = new Request(url, init);

    request.headers.set("X-Forwarded-For", address);
    // A web server always gets this header, and a request inside one process has none.
    if (typeof init?.body === "string" || init?.body instanceof URLSearchParams) {
      request.headers.set("Content-Length", String(Buffer.byteLength(String(init.body))));
    }
    sent.push(request.clone());

    return dashboard.app.handle(request);
  };

  const authProvider: OAuthClientProvider = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: "Robot", redirect_uris: [CALLBACK] },
    clientInformation: () => saved.client,
    saveClientInformation: (client) => {
      saved.client = client;
    },
    tokens: () => saved.tokens,
    saveTokens: (tokens) => {
      saved.tokens = tokens;
    },
    redirectToAuthorization: (page) => {
      saved.page = page;
    },
    saveCodeVerifier: (verifier) => {
      saved.verifier = verifier;
    },
    codeVerifier: () => saved.verifier ?? "",
    invalidateCredentials: (scope) => {
      if (scope === "tokens") delete saved.tokens;
    },
  };
  const createTransport = () => new StreamableHTTPClientTransport(new URL(ADDRESS), { authProvider, fetch: send });

  const open = async () => {
    const client = new Client({ name: "robot", version: "1.0.0" });

    clients.push(client);
    await client.connect(createTransport());

    return client;
  };

  /** The first try of an app, which ends at the page where the person decides. */
  const ask = async () => {
    expect(await open().catch((error: unknown) => error)).toBeInstanceOf(UnauthorizedError);

    const answer = await send(saved.page ?? "");

    return new URL(answer.headers.get("location") ?? "", ADDRESS);
  };

  const finish = (url: string) => createTransport().finishAuth(new URL(url).searchParams);

  return { saved, sent, send, open, ask, finish };
};

type Agent = ReturnType<typeof createAgent>;

const decide = (browser: Browser, page: URL, values: object) =>
  browser.send("POST", "/api/auth/oauth2/consent", { oauth_query: page.search.slice(1), ...values });

const connect = async (
  browser: Browser = dashboard.owner,
  scopes = [READ, WRITE, STAY],
  agent: Agent = createAgent(),
) => {
  const answer = await decide(browser, await agent.ask(), { accept: true, scope: scopes.join(" ") });

  expect(answer.status).toBe(200);
  await agent.finish((await readJson<{ url: string }>(answer)).url);

  return { ...agent, client: await agent.open() };
};

const call = async (client: Client, name: string, values: Record<string, unknown> = {}) => {
  const { content, isError } = await client.callTool({ name, arguments: values });
  const [first] = content;
  const text = first?.type === "text" ? first.text : "";

  return { isError: isError === true, text, value: isError ? null : (JSON.parse(text) as Record<string, unknown>) };
};

const upload = (client: Client, version: string) =>
  call(client, "upload_version", {
    channel: "clock",
    version,
    files: Object.entries(createFiles(version)).map(([path, content]) =>
      typeof content === "string"
        ? { path, content }
        : { path, content: Buffer.from(content).toString("base64"), encoding: "base64" },
    ),
  });

const readLog = async (path: string, browser = dashboard.owner) =>
  (await readJson<{ entries: Entry[] }>(browser.send("GET", path))).entries;

const listApps = (browser = dashboard.owner) =>
  readJson<{ id: string; name: string; canChange: boolean; connected: number }[]>(browser.send("GET", "/api/apps"));

const listTools = async (client: Client) => (await client.listTools()).tools.map(({ name }) => name);

describe("connecting an app", () => {
  test("ends with an app that can publish as the person", async () => {
    const { client } = await connect();

    expect(await listTools(client)).toEqual([
      "list_channels",
      "read_channel",
      "upload_version",
      "make_live",
      "set_rollout",
      "stop_rollout",
      "set_test_device",
      "remove_test_device",
      "turn_off_updates",
    ]);
    expect((await call(client, "list_channels")).text).toContain('"name":"clock"');

    const { value } = await upload(client, "1.0.0");
    const live = await call(client, "make_live", { channel: "clock", revision: value?.["revision"] });

    expect(live.value).toMatchObject({ version: "1.0.0" });
    expect((await dashboard.read()).live?.version).toBe("1.0.0");
    expect((await call(client, "read_channel", { channel: "clock" })).value).toMatchObject({
      live: { version: "1.0.0" },
      activity: [
        { action: "live", person: ACCOUNT.name, app: "Robot" },
        { action: "uploaded", person: ACCOUNT.name, app: "Robot" },
      ],
    });

    await call(client, "turn_off_updates", { channel: "clock" });

    expect((await dashboard.read()).live).toBeNull();
    expect((await readLog("/api/organizations/acme/log"))[0]).toMatchObject({
      action: "off",
      person: ACCOUNT.name,
      app: "Robot",
    });
  });

  test("ends with an app that can roll out a version and choose test devices", async () => {
    dashboard = createDashboard(host, {
      channels: [
        { name: "clock", organization: "acme" },
        { name: "beta", organization: "acme" },
      ],
    });
    await dashboard.createAccount();

    const { client } = await connect();
    const { value } = await upload(client, "1.0.0");
    const revision = value?.["revision"];
    const device = { channel: "clock", code: "ACDEFGHJ" };

    await call(client, "set_rollout", { channel: "clock", revision, share: 10 });
    expect(await dashboard.read()).toMatchObject({ live: null, rollout: { version: "1.0.0", share: 10 } });
    await call(client, "stop_rollout", { channel: "clock" });
    expect((await dashboard.read()).rollout).toBeNull();

    await call(client, "set_test_device", { ...device, revision });
    expect((await dashboard.read()).devices).toMatchObject([{ code: "ACDEFGHJ", name: null, version: "1.0.0" }]);
    await call(client, "set_test_device", { ...device, other_channel: "beta" });
    expect((await dashboard.read()).devices).toMatchObject([{ channel: host.address }]);
    expect(await call(client, "set_test_device", { ...device, other_channel: "weather" })).toMatchObject({
      isError: true,
    });
    await call(client, "remove_test_device", device);
    expect((await dashboard.read()).devices).toEqual([]);

    const log = await readLog("/api/organizations/acme/log");

    expect(log.slice(0, 5)).toMatchObject([
      { action: "device-removed", subject: "ACDEFGHJ", app: "Robot" },
      { action: "device-assigned", subject: "ACDEFGHJ", detail: "beta", app: "Robot" },
      { action: "device-assigned", subject: "ACDEFGHJ", detail: null, app: "Robot" },
      { action: "rollout-stopped", app: "Robot" },
      { action: "rollout", detail: "10", app: "Robot" },
    ]);
  });

  test.each([
    "http://localhost:33418/callback",
    "cursor://anysphere.cursor-mcp/callback",
    "https://agent.example.org/",
  ])("takes an app that only says it waits at %s", async (address) => {
    const answer = await createAgent().send("https://dashboard.example.org/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Robot", redirect_uris: [address], token_endpoint_auth_method: "none" }),
    });

    expect(await answer.text()).toContain(address);
    expect(answer.ok).toBe(true);
  });

  test("shows the page with the name of the app before the person decides", async () => {
    const agent = createAgent();
    const page = await agent.ask();

    expect(page.pathname).toBe("/connect");
    expect(page.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(page.searchParams.get("scope")?.split(" ").sort()).toEqual([READ, WRITE, STAY].sort());
    expect(
      await readJson(dashboard.openBrowser().send("GET", `/api/apps/${page.searchParams.get("client_id")}`)),
    ).toEqual({ name: "Robot" });
    expect((await dashboard.openBrowser().send("GET", "/api/apps/unknown")).status).toBe(404);
  });

  test("is in the security log and in the list of the person", async () => {
    await connect();

    expect(await listApps()).toMatchObject([{ name: "Robot", canChange: true }]);
    expect((await readLog("/api/account/log"))[0]).toMatchObject({
      action: "app-connected",
      subject: "Robot",
      detail: "change",
      person: ACCOUNT.name,
      app: null,
    });
  });

  test("gives no access to an app that the person refuses", async () => {
    const agent = createAgent();
    const answer = await decide(dashboard.owner, await agent.ask(), { accept: false });
    const { url } = await readJson<{ url: string }>(answer);

    expect(new URL(url).searchParams.get("error")).toBe("access_denied");
    expect(await listApps()).toEqual([]);
    expect((await readLog("/api/account/log"))[0]?.action).not.toBe("app-connected");
  });

  test("needs the session of a person, and the query that the dashboard signed", async () => {
    const agent = createAgent();
    const page = await agent.ask();

    expect((await decide(dashboard.openBrowser(), page, { accept: true })).status).toBe(401);

    page.searchParams.set("redirect_uri", "https://evil.example.com/callback");

    expect((await decide(dashboard.owner, page, { accept: true })).status).toBe(400);
    expect(await listApps()).toEqual([]);
  });

  test("always asks the person, also when the browser sends the cookies of an earlier answer", async () => {
    const agent = createAgent();

    await connect(dashboard.owner, [READ, WRITE, STAY], agent);

    for (const prompt of ["", "none", "login", "select_account"]) {
      const page = new URL(agent.saved.page ?? "");

      if (prompt) page.searchParams.set("prompt", prompt);

      const answer = await dashboard.owner.send("GET", `${page.pathname}${page.search}`);

      expect(new URL(answer.headers.get("location") ?? "", ADDRESS).pathname).toBe("/connect");
    }
  });

  test("is not possible for a server admin in the account of another person", async () => {
    const person = await dashboard.createPerson("member");
    const [user] = (await readJson<{ id: string; name: string }[]>(dashboard.owner.send("GET", "/api/users"))).filter(
      ({ name }) => name === "member",
    );

    await dashboard.owner.send("POST", `/api/users/${user?.id}/session`);

    expect((await decide(dashboard.owner, await createAgent().ask(), { accept: true })).status).toBe(403);
    expect(await listApps(person)).toEqual([]);
  });

  test("does not start from another website", async () => {
    const page = await createAgent().ask();
    const body = { oauth_query: page.search.slice(1), accept: true };
    const answer = await dashboard.owner.send("POST", "/api/auth/oauth2/consent", body, {
      Origin: "https://evil.example.com",
    });

    expect(answer.status).toBe(403);
  });
});

test("a plan far above its limit stops only the new versions of an app", async () => {
  const older = host.publish("1.0.1");
  const broken = host.publish("1.0.2");

  dashboard = createDashboard(host, { plan: { countUploads: () => ({ used: 1000, most: 10, corrections: 0 }) } });
  await dashboard.createAccount();

  const { client } = await connect();
  const use = async (name: string, values: object = {}) =>
    (await call(client, name, { channel: "clock", ...values })).isError;

  expect((await upload(client, "1.0.3")).text).toContain("All 10 uploads of this plan are used.");
  expect(await use("make_live", { revision: older })).toBe(false);
  expect(await use("set_rollout", { revision: broken, share: 10 })).toBe(false);
  expect(await use("stop_rollout")).toBe(false);
  expect(await dashboard.read()).toMatchObject({ live: { version: "1.0.1" }, rollout: null });
  expect(await use("turn_off_updates")).toBe(false);
  expect((await dashboard.read()).live).toBeNull();
});

describe("the rights of an app", () => {
  test("are only to look when the person chose that", async () => {
    await dashboard.upload("1.0.0");

    const { client } = await connect(dashboard.owner, [READ, STAY]);

    expect(await listTools(client)).toEqual(["list_channels", "read_channel"]);
    expect((await call(client, "read_channel", { channel: "clock" })).value).toMatchObject({
      versions: [{ version: "1.0.0" }],
    });
    expect(await listApps()).toMatchObject([{ canChange: false }]);
    expect((await readLog("/api/account/log"))[0]).toMatchObject({ detail: "read" });
  });

  test("end at the role of the person", async () => {
    const { client } = await connect(await dashboard.createPerson("member"));
    const { value } = await upload(client, "1.0.0");
    const change = { channel: "clock", revision: value?.["revision"] };

    for (const answer of [
      await call(client, "make_live", change),
      await call(client, "set_rollout", { ...change, share: 10 }),
      await call(client, "stop_rollout", { channel: "clock" }),
      await call(client, "set_test_device", { ...change, code: "ACDEFGHJ" }),
      await call(client, "remove_test_device", { channel: "clock", code: "ACDEFGHJ" }),
    ])
      expect(answer).toMatchObject({
        isError: true,
        text: "Your role does not allow this. Ask an admin of your organization.",
      });
    expect(await dashboard.read()).toMatchObject({ live: null, rollout: null, devices: [] });
  });

  test("do not show the channels of another organization", async () => {
    dashboard = createDashboard(host, {
      channels: [
        { name: "clock", organization: "acme" },
        { name: "weather", organization: "globex" },
      ],
    });
    await dashboard.createAccount();

    const { client } = await connect(await dashboard.createPerson("member"));

    expect((await call(client, "list_channels")).value).toMatchObject([{ name: "clock", organization: "acme" }]);
    expect(await call(client, "read_channel", { channel: "weather" })).toMatchObject({
      isError: true,
      text: "This channel does not exist, or you cannot see it.",
    });
  });

  test("become smaller for the old access too when the person connects the app again", async () => {
    const agent = createAgent();
    const { client } = await connect(dashboard.owner, [READ, WRITE, STAY], agent);
    const old = agent.saved.tokens;

    agent.saved.tokens = undefined as never;
    await connect(dashboard.owner, [READ, STAY], agent);
    agent.saved.tokens = old as never;

    expect(await listTools(client)).toEqual(["list_channels", "read_channel"]);
    expect(await listApps()).toHaveLength(1);
  });
});

describe("the end of the access", () => {
  const isLost = async ({ send, saved }: Agent) => {
    const answer = await send(ADDRESS, {
      method: "POST",
      headers: { Authorization: `Bearer ${saved.tokens?.access_token}` },
      body: "{}",
    });

    return answer.status === 401 && answer.headers.get("www-authenticate")?.includes("invalid_token") === true;
  };

  test("comes at once when the person disconnects the app", async () => {
    const { client, ...agent } = await connect();
    const { saved, send, ask, finish, open } = agent;
    const { refresh_token = "" } = saved.tokens ?? {};
    const [app] = await listApps();

    expect(await isLost(agent)).toBe(false);

    expect((await dashboard.owner.send("DELETE", `/api/apps/${app?.id}`)).status).toBe(204);
    expect(await listApps()).toEqual([]);
    expect((await readLog("/api/account/log"))[0]).toMatchObject({ action: "app-disconnected", subject: "Robot" });
    expect(
      (
        await send("https://dashboard.example.org/api/auth/oauth2/token", {
          method: "POST",
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token,
            client_id: saved.client?.client_id ?? "",
            client_secret: saved.client?.client_secret ?? "",
          }),
        })
      ).status,
    ).toBe(400);
    expect(await isLost(agent)).toBe(true);
    expect(await client.listTools().catch((error: unknown) => error)).toBeInstanceOf(UnauthorizedError);

    // The same app can come back.
    const answer = await decide(dashboard.owner, await ask(), { accept: true });

    await finish((await readJson<{ url: string }>(answer)).url);

    expect(await listTools(await open())).toHaveLength(9);
  });

  test("comes while the dashboard still reads the question of the app", async () => {
    const { saved } = await connect();
    const [app] = await listApps();
    const question = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_channels", arguments: {} },
    });
    const body = new ReadableStream(
      {
        pull: async (controller) => {
          await dashboard.owner.send("DELETE", `/api/apps/${app?.id}`);
          controller.enqueue(Buffer.from(question));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const answer = await dashboard.app.handle(
      new Request(ADDRESS, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${saved.tokens?.access_token}`,
          "Content-Length": String(question.length),
          "Content-Type": "application/json",
        },
        body,
      }),
    );
    const text = await answer.text();

    expect(answer.status).toBe(200);
    expect(text).toContain("The person disconnected this app from the dashboard.");
    expect(text).not.toContain("clock");
  });

  test("does not come from another person", async () => {
    const person = await dashboard.createPerson("member");

    await connect();

    const [app] = await listApps();

    await person.send("DELETE", `/api/apps/${app?.id}`);

    expect(await listApps()).toHaveLength(1);
  });

  test("comes with the block and with the end of the account", async () => {
    const agent = await connect(await dashboard.createPerson("member"));
    const users = await readJson<{ id: string; name: string }[]>(dashboard.owner.send("GET", "/api/users"));
    const id = users.find(({ name }) => name === "member")?.id;

    await dashboard.owner.send("PUT", `/api/users/${id}/block`);

    expect(await isLost(agent)).toBe(true);
    expect((await dashboard.owner.send("DELETE", `/api/users/${id}`)).status).toBe(204);
  });

  test("comes with a new password from a link", async () => {
    const agent = await connect(await dashboard.createPerson("member"));
    const users = await readJson<{ id: string; name: string }[]>(dashboard.owner.send("GET", "/api/users"));
    const id = users.find(({ name }) => name === "member")?.id;
    const { link } = await readJson<{ link: string }>(dashboard.owner.send("POST", `/api/users/${id}/password-link`));
    const token = new URL(link).searchParams.get("reset");

    await dashboard.openBrowser().send("POST", "/api/auth/reset-password", { token, newPassword: "another password" });

    expect(await isLost(agent)).toBe(true);
  });

  test("does not come with the end of the session", async () => {
    const { client, saved, open } = await connect();

    await dashboard.owner.send("POST", "/api/auth/sign-out");

    expect(await listTools(client)).toHaveLength(9);

    // The access is over after an hour, and the app gets a new one without the person.
    const first = saved.tokens?.access_token;

    saved.tokens = { ...(saved.tokens as OAuthTokens), access_token: "over" };

    expect(await listTools(await open())).toHaveLength(9);
    expect(saved.tokens.access_token).not.toBe(first as string);
  });
});

describe("a request without access", () => {
  test("learns where to get it", async () => {
    const { send } = createAgent();
    const answer = await send(ADDRESS, { method: "POST", body: "{}" });

    expect(answer.status).toBe(401);
    expect(answer.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://dashboard.example.org/.well-known/oauth-protected-resource/mcp"',
    );
    expect(
      await readJson(send("https://dashboard.example.org/.well-known/oauth-protected-resource/mcp")),
    ).toMatchObject({ resource: ADDRESS, authorization_servers: ["https://dashboard.example.org/api/auth"] });
    expect(
      await readJson(send("https://dashboard.example.org/.well-known/oauth-authorization-server/api/auth")),
    ).toMatchObject({ registration_endpoint: "https://dashboard.example.org/api/auth/oauth2/register" });
  });

  test("still learns it after another visitor asked too often", async () => {
    for (const path of [
      "oauth-protected-resource/mcp",
      "oauth-protected-resource",
      "oauth-authorization-server/api/auth",
    ]) {
      const address = `https://dashboard.example.org/.well-known/${path}`;
      const busy = createAgent();
      const statuses = new Set<number>();

      for (let count = 0; count < 150; count++) statuses.add((await busy.send(address)).status);

      expect([...statuses]).toEqual([200, 429]);
      expect((await createAgent().send(address)).status).toBe(200);
    }
  });

  test("cannot use the session of the browser", async () => {
    const answer = await dashboard.owner.send("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });

    expect(answer.status).toBe(401);
  });

  test("cannot send a large body, except to the address for agents", async () => {
    const { send } = createAgent();
    const body = "x".repeat(5000);
    const headers = { "Content-Type": "application/json" };

    expect(
      (await send("https://dashboard.example.org/api/auth/oauth2/register", { method: "POST", body, headers })).status,
    ).toBe(413);
    expect((await send(ADDRESS, { method: "POST", body, headers })).status).toBe(401);
  });

  test("finds the rest of the provider closed", async () => {
    for (const path of ["/oauth2/create-client", "/oauth2/introspect", "/oauth2/continue", "/token", "/jwks"]) {
      expect((await dashboard.owner.send("POST", `/api/auth${path}`, {}, ORIGIN)).status).toBe(404);
    }
  });
});

test("only the newest apps without a person stay", async () => {
  await connect();

  const row = dashboard.database.select().from(oauthClient).get();

  if (!row) throw new Error("The app is missing");

  for (let index = 0; index < 1005; index++) {
    const createdAt = new Date(Date.now() + index);

    dashboard.database
      .insert(oauthClient)
      .values({ ...row, id: `id-${index}`, clientId: `client-${index}`, createdAt })
      .run();
  }

  await createAgent().ask();

  const left = new Set(
    dashboard.database
      .select({ clientId: oauthClient.clientId })
      .from(oauthClient)
      .all()
      .map(({ clientId }) => clientId),
  );

  // The 1000 that waited, the connected one and the new one.
  expect(left.size).toBe(1002);
  expect(left.has(row.clientId)).toBe(true);
  expect(left.has("client-0")).toBe(false);
});
