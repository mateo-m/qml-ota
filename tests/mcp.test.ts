import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { createKeyPair, readPublicKey } from "../src/sign.js";

const CLI = join(import.meta.dir, "../src/cli.ts");

let folder: string;

let site: Bun.Server<undefined>;

let clients: Client[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "quilm-mcp-test-"));
  clients = [];
  site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const file = Bun.file(join(folder, "site", new URL(url).pathname));

      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });
});

afterEach(async () => {
  for (const client of clients) await client.close();
  await site.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

const createChannel = (name: string, id: string) => ({
  name,
  id,
  address: `${site.url.origin}/${name}/`,
  storage: { type: "folder", path: join(folder, "site", name) },
});

const getChannels = () => [createChannel("clock", "org.example.clock")];

const connect = async (args: readonly string[] = [], env: Record<string, string> = {}) => {
  const client = new Client({ name: "test", version: "1.0.0" });

  clients.push(client);
  writeFileSync(join(folder, "channels.json"), JSON.stringify(getChannels()));
  await client.connect(
    new StdioClientTransport({
      command: "bun",
      args: [CLI, "mcp", ...args],
      env: { ...(process.env as Record<string, string>), ...env },
    }),
  );

  return client;
};

const connectWithFile = (...args: string[]) => connect(["--channels", join(folder, "channels.json"), ...args]);

const call = async (client: Client, name: string, values: Record<string, unknown> = {}) => {
  const { content, isError } = await client.callTool({ name, arguments: values });
  const [first] = content as { text: string }[];

  return { text: first?.text ?? "", isError: isError === true };
};

const read = async <Value>(client: Client, name: string, values?: Record<string, unknown>) => {
  const { text, isError } = await call(client, name, values);

  if (isError) throw new Error(text);

  return JSON.parse(text) as Value;
};

const build = (title: string) => {
  const source = join(folder, "source", title);

  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "Root.qml"), `import QtQuick 2.15\nItem { property string title: "${title}" }\n`);

  return source;
};

type Uploaded = { revision: string; isSigned: boolean; warnings: string[] };

const upload = (client: Client, version: string, source = build(version)) =>
  read<Uploaded>(client, "upload_version", { channel: "clock", version, folder: source });

describe("the tools for an agent", () => {
  test("send an update, go back and turn updates off", async () => {
    const client = await connectWithFile();

    expect(await read(client, "list_channels")).toEqual([
      { name: "clock", id: "org.example.clock", address: `${site.url.origin}/clock/` },
    ]);

    const first = await upload(client, "1.0.1");

    expect(await read(client, "read_channel", { channel: "clock" })).toMatchObject({
      live: null,
      versions: [{ version: "1.0.1", revision: first.revision, isSigned: false }],
    });
    await read(client, "make_live", { channel: "clock", revision: first.revision });

    const second = await upload(client, "1.0.2");

    await read(client, "make_live", { channel: "clock", revision: second.revision });
    await read(client, "make_live", { channel: "clock", revision: first.revision });
    expect(await read(client, "read_channel", { channel: "clock" })).toMatchObject({
      live: { version: "1.0.1" },
      served: { status: "same" },
      versions: [{ version: "1.0.2" }, { version: "1.0.1" }],
    });
    await read(client, "turn_off_updates", { channel: "clock" });
    expect(existsSync(join(folder, "site/clock/current.json"))).toBe(false);
    expect(await call(client, "turn_off_updates", { channel: "clock" })).toEqual({
      text: "Updates are already off.",
      isError: true,
    });
  });

  test("give a version to a part of the devices, and to one test device", async () => {
    const client = await connect([], {
      CHANNELS: JSON.stringify([
        ...getChannels(),
        createChannel("clock-beta", "org.example.clock"),
        createChannel("weather", "org.example.weather"),
      ]),
    });
    const { revision } = await upload(client, "1.0.1");
    const use = (name: string, values: object) => call(client, name, { channel: "clock", ...values });
    const look = () => read<object>(client, "read_channel", { channel: "clock" });
    const code = "ACDE3467";

    await use("set_rollout", { revision, share: 10 });
    await use("set_test_device", { code, revision });
    expect(await look()).toMatchObject({
      live: null,
      rollout: { version: "1.0.1", share: 10 },
      devices: [{ code, version: "1.0.1", revision }],
    });
    expect((await use("stop_rollout", {})).text).toBe('{"rollout":null}');
    await use("set_test_device", { code, other_channel: "clock-beta" });
    expect(await look()).toMatchObject({
      rollout: null,
      devices: [{ code, channel: `${site.url.origin}/clock-beta/` }],
    });
    for (const other of ["weather", "clock", "nothing"]) {
      expect(await use("set_test_device", { code, other_channel: other })).toEqual({
        text: `There is no other channel ${other} for this app.`,
        isError: true,
      });
    }
    expect((await use("set_test_device", { code })).text).toContain("Give either revision or other_channel.");
    expect((await use("set_rollout", { revision, share: 100 })).isError).toBe(true);
    await use("remove_test_device", { code });
    expect(await look()).toMatchObject({ devices: [] });
  });

  test("say which ones change something on the devices", async () => {
    const { tools } = await (await connectWithFile()).listTools();
    const pick = (hint: "readOnlyHint" | "destructiveHint") =>
      tools.filter(({ annotations }) => annotations?.[hint] === true).map(({ name }) => name);

    expect(tools).toHaveLength(9);
    expect(pick("readOnlyHint")).toEqual(["list_channels", "read_channel"]);
    expect(pick("destructiveHint")).toEqual([
      "make_live",
      "set_rollout",
      "stop_rollout",
      "set_test_device",
      "remove_test_device",
      "turn_off_updates",
    ]);
  });

  test("can only look with --read-only, also without the key", async () => {
    const client = await connect(["--channels", join(folder, "channels.json"), "--read-only"], {
      QUILM_PRIVATE_KEY: "no key",
    });
    const { tools } = await client.listTools();

    expect(tools.map(({ name }) => name)).toEqual(["list_channels", "read_channel"]);
  });

  test("read the channels from the variable of the dashboard", async () => {
    const channels = getChannels().map((channel) => ({ ...channel, organization: "acme" }));
    const client = await connect([], { CHANNELS: JSON.stringify(channels) });

    expect(await read(client, "list_channels")).toHaveLength(1);
  });

  test.each([
    ["a channel that is not there", "read_channel", { channel: "other" }, "There is no channel other"],
    [
      "a folder that is not there",
      "upload_version",
      { version: "1.0.1", folder: join(tmpdir(), "nothing") },
      "no folder",
    ],
    ["a folder with a relative path", "upload_version", { version: "1.0.1", folder: "build" }, "absolute path"],
    ["a revision that is not there", "make_live", { revision: "0123456789abcdef" }, "not on the host any more"],
  ])("explain the problem with %s", async (_, name, values, message) => {
    const answer = await call(await connectWithFile(), name, { channel: "clock", ...values });

    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(message);
  });

  test("keep the live version when the host misses a file, and name the file", async () => {
    const client = await connectWithFile();
    const { revision } = await upload(client, "1.0.1");

    await site.stop(true);
    site = Bun.serve({
      hostname: "127.0.0.1",
      port: Number(site.url.port),
      fetch: () => new Response("", { status: 404 }),
    });

    const answer = await call(client, "make_live", { channel: "clock", revision });

    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(`${revision}/Root.qml: status 404`);
    expect(existsSync(join(folder, "site/clock/current.json"))).toBe(false);
  });
});

describe("an agent on a computer with the private key", () => {
  const writeKey = () => {
    const path = join(folder, "app.key");

    writeFileSync(path, createKeyPair().privateKey, { mode: 0o600 });

    return path;
  };

  test("signs each version", async () => {
    const client = await connectWithFile("--key", writeKey());
    const { revision, isSigned } = await upload(client, "1.0.1");

    expect(isSigned).toBe(true);
    expect(readFileSync(join(folder, `site/clock/${revision}.signed.json`), "utf8")).toContain("signatures");
    expect(await read(client, "read_channel", { channel: "clock" })).toMatchObject({ versions: [{ isSigned: true }] });
  });

  test("learns that the launcher trusts only one key, or not this one", async () => {
    const source = build("the app");
    const key = writeKey();
    const client = await connectWithFile("--key", key);
    const trust = (publicKey: string) =>
      writeFileSync(join(source, "main.qml"), `import "ota"\nUpdateLoader { publicKeys: ["${publicKey}"] }\n`);

    trust(createKeyPair().publicKey);
    expect(
      (await call(client, "upload_version", { channel: "clock", version: "1.0.1", folder: source })).text,
    ).toContain("main.qml, line 2: this app does not trust the key of this update");
    trust(readPublicKey(readFileSync(key, "utf8")));
    expect((await upload(client, "1.0.1", source)).warnings.join("\n")).toContain("trusts only one key");
  });

  test("keeps each signature when it repairs a version", async () => {
    const source = build("the app");
    const signed = await connectWithFile("--key", writeKey());
    const { revision } = await upload(signed, "1.0.1", source);
    const readFiles = () => readFileSync(join(folder, `site/clock/${revision}.signed.json`), "utf8");
    const before = readFiles();

    writeFileSync(join(folder, `site/clock/${revision}.parts.json`), "{");

    const other = await connectWithFile("--key", writeKey());

    expect(
      (await call(other, "upload_version", { channel: "clock", version: "1.0.1", folder: source })).text,
    ).toContain("Sign them with that key too.");
    expect(readFiles()).toBe(before);
  });

  test("says why a launcher cannot keep a version on the device", async () => {
    const source = build("the app");

    writeFileSync(join(source, "Root.qml"), 'import QtQuick 2.15\nItem { WorkerScript { source: "a.js" } }\n');
    const { warnings } = await upload(await connectWithFile(), "1.0.1", source);

    expect(warnings.join("\n")).toContain("cannot keep this update on the device");
  });

  test("adds a signature to a version without one, and only for the same number", async () => {
    const source = build("the app");

    await upload(await connectWithFile(), "1.0.1", source);

    const client = await connectWithFile("--key", writeKey());

    expect(
      (await call(client, "upload_version", { channel: "clock", version: "1.0.2", folder: source })).text,
    ).toContain("already here as version 1.0.1");
    expect(readdirSync(join(folder, "site/clock")).filter((name) => name.endsWith(".signed.json"))).toEqual([]);
    expect((await upload(client, "1.0.1", source)).isSigned).toBe(true);
    expect(
      (await call(client, "upload_version", { channel: "clock", version: "1.0.1", folder: source })).text,
    ).toContain("already here as version 1.0.1");
  });
});

test.each([
  ["no channels", [], {}, "Give --channels"],
  ["a file that is not there", ["--channels", "nothing.json"], {}, "nothing.json"],
  ["wrong channels", [], { CHANNELS: "[]" }, "CHANNELS is not correct at /"],
])("the command stops with %s", (_, args, env, message) => {
  const { CHANNELS: _channels, ...rest } = process.env;
  const { exitCode, stderr } = Bun.spawnSync(["bun", CLI, "mcp", ...args], { env: { ...rest, ...env } });

  expect(exitCode).toBe(1);
  expect(stderr.toString()).toContain(message);
});
