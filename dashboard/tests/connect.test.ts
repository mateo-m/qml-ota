import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";

import { AGENT_PATH } from "../../src/access.js";
import { createKeyPair } from "../../src/sign.js";
import { deviceCode } from "../server/schema.ts";
import { ACCOUNT, createDashboard, createFiles, createHost, type Host, readJson } from "./host.ts";

const CLI = join(import.meta.dir, "../../src/cli.ts");

const IMPORT = `import { createConnection } from ${JSON.stringify(join(import.meta.dir, "../../src/connection.ts"))};`;

/** Opens the connection to the address in its argument, and prints the request that this needs. */
const OPEN = `
  ${IMPORT}

  globalThis.fetch = async (url) => {
    throw new Error("asked " + url);
  };
  console.log(await createConnection(process.argv.at(-1), false).open(Date.now() + 5000).then(() => "nothing", String));
`;

/** Two agents that open the connection to a dashboard at the same moment. They have one second, and print how long they waited. */
const OPEN_SLOWLY = `
  ${IMPORT}

  const start = Date.now();
  const open = () => createConnection(process.argv.at(-1), false).open(start + 1000).then(() => "nothing", String);

  await Promise.all([open(), open()]);
  console.log(Date.now() - start);
`;

/** An agent asks for the answer of the person every 5 seconds, which is as long as a test can take by default. */
const WAIT_MS = 30_000;

let host: Host;

let server: Bun.Server<undefined>;

let dashboard: ReturnType<typeof createDashboard>;

/** Answers the agent in place of the dashboard, when a test sets it. */
let old: { fetch: (request: Request) => Response | Promise<Response> } | null;

let clients: Client[];

let computers = 0;

beforeEach(async () => {
  host = createHost();
  clients = [];
  old = null;
  computers += 1;
  // Better Auth counts the requests of an address for the whole process, and the tests share it.
  const address = `10.2.0.${computers}`;

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: (request) => {
      const headers = new Headers(request.headers);

      headers.set("X-Forwarded-For", address);

      if (old && new URL(request.url).pathname === AGENT_PATH) return old.fetch(request);

      return dashboard.app.handle(new Request(request, { headers }));
    },
  });
  dashboard = createDashboard(host, { url: server.url.origin });
  await dashboard.createAccount();
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await server.stop(true);
  await host.close();
});

const getEnvironment = () => ({
  ...(process.env as Record<string, string>),
  HOME: host.folder,
  USERPROFILE: host.folder,
});

/** An agent on a computer that no person looks at. */
const openAgent = async (...args: string[]) => {
  const client = new Client({ name: "robot", version: "1.0.0" });

  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp", "--dashboard", server.url.origin, ...args],
      env: getEnvironment(),
    }),
  );

  const call = async (name: string, values: Record<string, unknown> = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: values });
    const [first] = content;

    return { text: first?.type === "text" ? first.text : "", isError: isError === true };
  };

  return { client, call };
};

type Agent = Awaited<ReturnType<typeof openAgent>>;

const askForLink = async ({ call }: Agent) => {
  const { text, isError } = await call("list_channels");
  const code = /user_code=(\w+)/.exec(text)?.[1] ?? "";

  expect(isError).toBe(true);
  expect(text).toContain(`${server.url.origin}/connect?user_code=${code}`);
  expect(text).toContain(`the code ${code.slice(0, 4)}-${code.slice(4)}.`);

  return code;
};

const answer = (code: string, access: string, browser = dashboard.owner) =>
  browser.send("POST", `/api/codes/${code}`, { access });

const listApps = () =>
  readJson<{ id: string; name: string; canChange: boolean }[]>(dashboard.owner.send("GET", "/api/apps"));

const findSaved = () => {
  const folder = join(host.folder, ".quilm");

  return join(folder, readdirSync(folder).find((name) => name.endsWith(".json")) ?? "");
};

/** What the computer of the agents keeps about the dashboard. */
const readSaved = () =>
  JSON.parse(readFileSync(findSaved(), "utf8")) as { link?: { seconds: number }; tokens?: { access: string } };

const build = () => {
  const folder = join(host.folder, "app");

  mkdirSync(join(folder, "parts"), { recursive: true });
  for (const [path, content] of Object.entries(createFiles("1.0.0"))) writeFileSync(join(folder, path), content);

  return folder;
};

describe("an agent on another computer", () => {
  test("works after a person opens its link and connects it", async () => {
    const agent = await openAgent();
    const code = await askForLink(agent);
    const request = await readJson<{ name: string }>(dashboard.owner.send("GET", `/api/codes/${code}`));

    expect(request).toMatchObject({ name: expect.stringContaining("Quilm on ") as string, canChange: true });
    expect((await answer(code, "change")).status).toBe(204);
    expect((await agent.call("list_channels")).text).toContain('"name":"clock"');

    const uploaded = await agent.call("upload_version", { channel: "clock", version: "1.0.0", folder: build() });
    const { revision } = JSON.parse(uploaded.text) as { revision: string };

    expect(await agent.call("make_live", { channel: "clock", revision })).toMatchObject({ isError: false });
    expect(await dashboard.read()).toMatchObject({
      live: { version: "1.0.0" },
      activity: [{ action: "live", person: ACCOUNT.name, app: request.name }, { action: "uploaded" }],
    });
    expect(await listApps()).toMatchObject([{ name: request.name, canChange: true }]);

    const { entries } = await readJson<{ entries: object[] }>(dashboard.owner.send("GET", "/api/account/log"));

    expect(entries[0]).toMatchObject({ action: "app-connected", subject: request.name, detail: "change" });
    // The next agent on this computer needs no link.
    expect((await (await openAgent()).call("list_channels")).isError).toBe(false);
  });

  test("rolls out a version and chooses a test device", async () => {
    dashboard = createDashboard(host, {
      url: server.url.origin,
      channels: [
        { name: "clock", organization: "acme" },
        { name: "beta", organization: "acme" },
      ],
    });
    await dashboard.createAccount();

    const agent = await openAgent();

    await answer(await askForLink(agent), "change");

    const uploaded = await agent.call("upload_version", { channel: "clock", version: "1.0.0", folder: build() });
    const { revision } = JSON.parse(uploaded.text) as { revision: string };
    const device = { channel: "clock", code: "ACDEFGHJ" };

    await agent.call("set_rollout", { channel: "clock", revision, share: 10 });
    await agent.call("set_test_device", { ...device, revision });
    expect(await dashboard.read()).toMatchObject({
      live: null,
      rollout: { version: "1.0.0", share: 10 },
      devices: [{ code: "ACDEFGHJ", version: "1.0.0" }],
    });
    await agent.call("set_test_device", { ...device, other_channel: "beta" });
    expect((await dashboard.read()).devices).toMatchObject([{ channel: host.address }]);
    await agent.call("stop_rollout", { channel: "clock" });
    await agent.call("remove_test_device", device);
    expect(await dashboard.read()).toMatchObject({ live: null, rollout: null, devices: [] });
  });

  test(
    "gets the answer of the person while it waits",
    async () => {
      const agent = await openAgent();
      const code = await askForLink(agent);
      const waiting = agent.call("list_channels");

      await Bun.sleep(1000);
      await answer(code, "change");

      expect((await waiting).isError).toBe(false);
    },
    WAIT_MS,
  );

  test(
    "gives the same link to each agent on the computer",
    async () => {
      const [first, second] = [await openAgent(), await openAgent()];
      const [code, other] = await Promise.all([askForLink(first), askForLink(second)]);

      expect(other).toBe(code);

      await answer(code, "change");

      const answers = await Promise.all([first.call("list_channels"), second.call("list_channels")]);

      expect(answers.map(({ isError }) => isError)).toEqual([false, false]);
      expect(await listApps()).toHaveLength(1);
    },
    WAIT_MS,
  );

  test(
    "asks less often, with all agents on the computer, after the dashboard says so",
    async () => {
      await askForLink(await openAgent());

      const second = await openAgent();

      await askForLink(second);
      expect(readSaved().link?.seconds).toBe(5);

      // The next question is too early. The end of the test closes this agent while it waits.
      void second.call("list_channels").catch(() => undefined);
      await Bun.sleep(1000);
      expect(readSaved().link?.seconds).toBe(10);
    },
    WAIT_MS,
  );

  test("renews its access, also when two agents do it at the same moment", async () => {
    const agents = [await openAgent(), await openAgent()];
    const [first] = agents as [Agent, Agent];

    await answer(await askForLink(first), "change");
    await first.call("list_channels");

    const saved = readSaved();

    writeFileSync(findSaved(), JSON.stringify({ ...saved, tokens: { ...saved.tokens, expires: 0 } }));

    const answers = await Promise.all(agents.map(({ call }) => call("list_channels")));

    expect(answers.map(({ isError }) => isError)).toEqual([false, false]);
    expect(readSaved().tokens?.access).not.toBe(saved.tokens?.access);
    expect((await first.call("list_channels")).isError).toBe(false);
  });

  test("keeps its access for the exact address of the dashboard", async () => {
    const agent = await openAgent();

    await answer(await askForLink(agent), "change");
    await agent.call("list_channels");

    const open = (address: string) => Bun.$`${process.execPath} -e ${OPEN} ${address}`.env(getEnvironment()).text();
    const other = server.url.origin.replace("http:", "https:");

    expect(await open(server.url.origin)).toBe("nothing\n");
    expect(await open(other)).toContain(`asked ${other}/`);
  });

  test("gives up in time when the dashboard is slow and another agent is first", async () => {
    using slow = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async () => {
        await Bun.sleep(3000);

        return new Response(null, { status: 503 });
      },
    });
    const waited = await Bun.$`${process.execPath} -e ${OPEN_SLOWLY} ${slow.url.origin}`.env(getEnvironment()).text();

    expect(Number(waited)).toBeWithin(900, 2500);
  });

  test("can only look when the person chose that", async () => {
    const agent = await openAgent();

    await answer(await askForLink(agent), "read");

    expect((await agent.call("read_channel", { channel: "clock" })).isError).toBe(false);
    expect(await agent.call("upload_version", { channel: "clock", version: "1.0.0", folder: build() })).toEqual({
      isError: true,
      text: "The person lets this app only look at channels.",
    });
    expect(await listApps()).toMatchObject([{ canChange: false }]);
  });

  test("explains what a device gets, and says when the dashboard is too old for that", async () => {
    const agent = await openAgent();
    const device = { channel: "clock", version: "1.0.0", code: "ACDE-FGHJ", public_keys: [] };

    await answer(await askForLink(agent), "read");
    host.publish("1.0.1");

    const explained = await agent.call("explain_update", device);

    expect(JSON.parse(explained.text)).toMatchObject({
      answer: "This device gets version 1.0.1, because it is the live version, and it is newer than the installed one.",
      gets: { version: "1.0.1", channel: host.address },
      causes: [{ code: "live", kind: "expected" }],
    });

    old = createMcpHandler(() => {
      const server = new McpServer({ name: "quilm", version: "0.1.0" });

      server.registerTool("list_channels", {}, () => ({ content: [] }));

      return server;
    });
    expect(await agent.call("explain_update", device)).toEqual({
      isError: true,
      text: "This dashboard is older than the quilm command and does not have this tool. Ask the person to update the dashboard.",
    });
  });

  test("sends nothing of a folder with a private key", async () => {
    const agent = await openAgent();
    const folder = build();

    await answer(await askForLink(agent), "change");
    writeFileSync(join(folder, "parts", "ota.pem"), createKeyPair().privateKey);

    // The dashboard has other words for this, so the answer is from the computer of the agent.
    expect(await agent.call("upload_version", { channel: "clock", version: "1.0.0", folder })).toEqual({
      isError: true,
      text: "parts/ota.pem has a private key. Nothing was uploaded. Take it out of the folder first.",
    });
  });

  test("asks only to look with --read-only, and has no tool for more", async () => {
    const agent = await openAgent("--read-only");
    const code = await askForLink(agent);

    expect(await readJson(dashboard.owner.send("GET", `/api/codes/${code}`))).toMatchObject({ canChange: false });

    // A page that sends more than the agent asked for gives nothing more.
    await answer(code, "change");

    expect(await listApps()).toMatchObject([{ canChange: false }]);
    expect((await agent.client.listTools()).tools.map(({ name }) => name)).toEqual([
      "list_channels",
      "read_channel",
      "explain_update",
    ]);
  });

  test("stops when the person says no, and asks again only later", async () => {
    const agent = await openAgent();
    const code = await askForLink(agent);

    await answer(code, "none");

    expect(await agent.call("list_channels")).toEqual({
      isError: true,
      text: "The person did not connect this computer. Ask them before you try again.",
    });
    expect(await listApps()).toEqual([]);
    expect(await askForLink(agent)).not.toBe(code);
  });

  test("gives a new link after the person disconnected it", async () => {
    const agent = await openAgent();

    await answer(await askForLink(agent), "change");
    await agent.call("list_channels");

    const [app] = await listApps();

    await dashboard.owner.send("DELETE", `/api/apps/${app?.id}`);
    await answer(await askForLink(agent), "read");

    expect((await agent.call("list_channels")).isError).toBe(false);
    expect(await listApps()).toHaveLength(1);
  });
});

describe("a link", () => {
  test("works once, and not after its end", async () => {
    const agent = await openAgent();
    const code = await askForLink(agent);

    dashboard.database
      .update(deviceCode)
      .set({ expiresAt: new Date(0) })
      .run();

    expect((await dashboard.owner.send("GET", `/api/codes/${code}`)).status).toBe(404);
    expect((await answer(code, "change")).status).toBe(404);

    const next = await askForLink(agent);

    expect(next).not.toBe(code);
    expect((await answer(next, "read")).status).toBe(204);
    expect((await answer(next, "change")).status).toBe(404);
    expect(await listApps()).toMatchObject([{ canChange: false }]);
  });

  test("needs the session of the person themselves, on the page of the dashboard", async () => {
    const code = await askForLink(await openAgent());

    await dashboard.createPerson("member");

    const users = await readJson<{ id: string; name: string }[]>(dashboard.owner.send("GET", "/api/users"));

    expect((await dashboard.openBrowser().send("GET", `/api/codes/${code}`)).status).toBe(401);
    expect((await answer(code, "change", dashboard.openBrowser())).status).toBe(401);
    expect(
      (
        await dashboard.owner.send(
          "POST",
          `/api/codes/${code}`,
          { access: "change" },
          { Origin: "https://evil.example.com" },
        )
      ).status,
    ).toBe(403);

    await dashboard.owner.send("POST", `/api/users/${users.find(({ name }) => name === "member")?.id}/session`);

    expect((await answer(code, "change")).status).toBe(403);
  });

  test("never gives the session of the person", async () => {
    const code = await askForLink(await openAgent());

    await answer(code, "change");

    for (const [method, path] of [
      ["POST", "/device/token"],
      ["GET", `/device?user_code=${code}`],
      ["POST", "/device/approve"],
      ["POST", "/device/deny"],
    ] as const) {
      expect((await dashboard.owner.send(method, `/api/auth${path}`, method === "POST" ? {} : undefined)).status).toBe(
        404,
      );
    }
  });
});
