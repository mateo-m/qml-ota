import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Update, checkChannel, isChannel, publishUpdate } from "../src/index.js";
import { answerEndlessly } from "./endless.js";

let folder: string;

let source: string;

let channelFolder: string;

const write = (path: string, text: string) => {
  mkdirSync(join(source, path, ".."), { recursive: true });
  writeFileSync(join(source, path), text);
};

const publish = (changes: Partial<Update> = {}) =>
  publishUpdate({
    ...{ id: "org.example.clock", version: "1.0.1", entry: "Root.qml", source, channelFolder },
    ...changes,
  });

const readCurrent = () => readFileSync(join(channelFolder, "current.json"), "utf-8");

const listPublished = (revision: string) =>
  readdirSync(join(channelFolder, revision), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ name }) => name)
    .sort();

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "quilm-publish-"));
  source = join(folder, "app");
  channelFolder = join(folder, "site", "org.example.clock", "1");
  write("Root.qml", "import QtQuick 2.15\nItem {}\n");
  write("qmldir", "Title 1.0 Title.qml\n");
  write("parts/Hand.qml", "import QtQuick 2.15\nItem {}\n");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

// sha256 of "<path>\0<size>\0<bytes>" for each file in the order of the paths, computed with sha256sum. An installed launcher and a cache know a version by this value.
const FLAT_REVISION = "6ee2b061c6502fde984e4615";

const NESTED_REVISION = "cc3115326e9219f8f3674805";

describe("the revision", () => {
  test("is a stable hash of the names and the contents", () => {
    expect(publish({ files: ["qmldir", "Root.qml"] }).revision).toBe(FLAT_REVISION);
  });

  test("has the path of a file in a subfolder, with forward slashes", () => {
    expect(publish().revision).toBe(NESTED_REVISION);
    expect(publish({ files: ["parts/Hand.qml", "qmldir", "Root.qml"] }).revision).toBe(NESTED_REVISION);
  });

  test("can come from the caller", () => {
    expect(publish({ revision: "0123456789abcdef" }).revision).toBe("0123456789abcdef");
    expect(readCurrent()).toContain('"revision":"0123456789abcdef"');
  });
});

describe("a published update", () => {
  test("has no line that makes Qt 6 look for the installed files", () => {
    write(
      "qmldir",
      "module App\r\noptional plugin Appplugin\r\nprefer :/qt/qml/App/\r\nplugin Other lib\r\nTitle 1.0 Title.qml\r\n",
    );

    const { revision } = publish();

    expect(readFileSync(join(channelFolder, revision, "qmldir"), "utf-8")).toBe(
      "module App\r\n\r\n\r\n\r\nTitle 1.0 Title.qml\r\n",
    );
    expect(readFileSync(join(source, "qmldir"), "utf-8")).toContain("prefer");
  });

  test("has the format that installed launchers read", () => {
    publish({ revision: "0123456789abcdef01234567" });
    expect(readCurrent()).toBe(
      '{"id":"org.example.clock","api":1,"version":"1.0.1","revision":"0123456789abcdef01234567"}\n',
    );
  });

  test("holds only the listed files", () => {
    const { revision } = publish({ files: ["Root.qml", "parts/Hand.qml"] });

    expect(listPublished(revision)).toEqual(["Hand.qml", "Root.qml"]);
  });

  test("leaves out hidden files when there is no list", () => {
    write(".DS_Store", "x");
    write(".git/config", "x");
    expect(listPublished(publish().revision)).toEqual(["Hand.qml", "Root.qml", "qmldir"]);
  });

  test("keeps the older revisions", () => {
    const first = publish();

    write("Root.qml", "import QtQuick 2.15\nFocusScope {}\n");

    const second = publish({ version: "1.0.2" });

    expect(second.revision).not.toBe(first.revision);
    expect(listPublished(first.revision)).toEqual(["Hand.qml", "Root.qml", "qmldir"]);
    expect(readCurrent()).toContain(`"version":"1.0.2","revision":"${second.revision}"`);
  });

  test("keeps what current.json said for each revision", () => {
    const first = publish();
    const current = readCurrent();

    write("Root.qml", "import QtQuick 2.15\nFocusScope {}\n");
    publish({ version: "1.0.2" });

    expect(readFileSync(join(channelFolder, `${first.revision}.json`), "utf-8")).toBe(current);
  });

  test("can be published again", () => {
    const first = publish();
    const current = readCurrent();

    expect(publish()).toEqual(first);
    expect(readCurrent()).toBe(current);
    expect(readdirSync(channelFolder).sort()).toEqual(
      [first.revision, `${first.revision}.json`, "current.json"].sort(),
    );
  });

  test("is complete after a run that stopped halfway", () => {
    const revision = "0123456789abcdef";
    const unfinished = join(channelFolder, `.${revision}`);

    mkdirSync(unfinished, { recursive: true });
    writeFileSync(join(unfinished, "Old.qml"), "Item {");
    publish({ revision });
    expect(listPublished(revision)).toEqual(["Hand.qml", "Root.qml", "qmldir"]);
    expect(existsSync(unfinished)).toBe(false);
  });

  test("does not change under the same revision", () => {
    const revision = "0123456789abcdef";

    publish({ revision });
    write("Root.qml", "import QtQuick 2.15\nFocusScope {}\n");
    expect(() => publish({ revision, version: "1.0.2" })).toThrow("already published");
    expect(readCurrent()).toContain('"version":"1.0.1"');
  });
});

describe("a wrong update writes nothing", () => {
  const names = ["../Root.qml", "/Root.qml", "a//b.qml", "my file.qml", "é.qml", "_a.qml", ".a.qml"];

  test.each([...names, "a.", "parts\\Hand.qml", "a?.qml", "a%20.qml", "parts/"])("name %p", (name) => {
    expect(() => publish({ files: ["Root.qml", name] })).toThrow("Invalid file name");
    expect(existsSync(channelFolder)).toBe(false);
  });

  test.each([
    { id: "clock" },
    { id: "org.example.Clock" },
    { id: "org.example/clock" },
    { version: "1.0" },
    { version: "1.0.100000" },
    { version: "v1.0.0" },
    { revision: "0123456789abcde" },
    { revision: "0123456789ABCDEF" },
    { revision: "../0123456789abcdef" },
    { revision: "a".repeat(65) },
    { entry: "parts/Hand.qml" },
    { entry: "qmldir" },
  ])("%p", (changes) => {
    expect(() => publish(changes)).toThrow("Invalid");
    expect(existsSync(channelFolder)).toBe(false);
  });

  test("without its entry", () => {
    expect(() => publish({ entry: "App.qml" })).toThrow("App.qml");
    expect(existsSync(channelFolder)).toBe(false);
  });

  test("with a file that does not exist", () => {
    expect(() => publish({ files: ["Root.qml", "Gone.qml"] })).toThrow("Gone.qml");
    expect(existsSync(channelFolder)).toBe(false);
  });
});

describe("a check of the host", () => {
  let served: string;

  let server: Bun.Server<undefined>;

  const checkHost = () => checkChannel({ channelFolder, channel: `${server.url.origin}/clock/1/` });

  beforeEach(() => {
    const { revision } = publish();

    served = join(folder, "served");
    cpSync(channelFolder, served, { recursive: true });
    write("motion.js", "function a() {}\nfunction rest() {}\n");
    expect(publish({ version: "1.0.2" }).revision).not.toBe(revision);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async ({ url }) => {
        const file = Bun.file(join(served, new URL(url).pathname.replace("/clock/1/", "")));

        return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
      },
    });
  });

  afterEach(() => server.stop(true));

  const upload = () => cpSync(channelFolder, served, { recursive: true });

  const readRevision = () => (JSON.parse(readCurrent()) as { revision: string }).revision;

  test("passes when it serves the same files", async () => {
    upload();
    expect(await checkHost()).toEqual({ revision: readRevision(), isCurrent: true });
  });

  test("tells when launchers do not get it yet", async () => {
    cpSync(join(channelFolder, readRevision()), join(served, readRevision()), { recursive: true });
    expect(await checkHost()).toEqual({ revision: readRevision(), isCurrent: false });
  });

  test("names a file that lost its end and still parses", async () => {
    upload();
    writeFileSync(join(served, readRevision(), "motion.js"), "function a() {}\n");
    await expect(checkHost()).rejects.toThrow(`${readRevision()}/motion.js: 16 bytes that differ from the 35`);
  });

  test("names the files that are not there yet", async () => {
    await expect(checkHost()).rejects.toThrow(/Root\.qml: status 404\n.+motion\.js: status 404/);
  });

  test("ends with its signal when the host never answers", async () => {
    upload();
    server.reload({ fetch: () => new Promise<Response>(() => undefined) });
    await expect(
      checkChannel({
        channelFolder,
        channel: `${server.url.origin}/clock/1/`,
        signal: AbortSignal.timeout(50),
      }),
    ).rejects.toThrow("motion.js: The operation timed out");
  });

  test("ends with its signal when only current.json gets no answer", async () => {
    upload();
    server.reload({
      fetch: ({ url }) =>
        url.includes("current.json")
          ? new Promise<Response>(() => undefined)
          : new Response(Bun.file(join(served, new URL(url).pathname.replace("/clock/1/", "")))),
    });
    await expect(
      checkChannel({
        channelFolder,
        channel: `${server.url.origin}/clock/1/`,
        signal: AbortSignal.timeout(500),
      }),
    ).rejects.toThrow("The operation timed out");
  });

  test("stops at a file that is longer than the published one", async () => {
    upload();
    server.reload({ fetch: answerEndlessly });
    await expect(checkHost()).rejects.toThrow(`${readRevision()}/motion.js: more than the 35 published bytes`);
  });

  test("does not take an address that the launcher refuses", async () => {
    await expect(checkChannel({ channelFolder, channel: server.url.origin })).rejects.toThrow("Invalid channel");
  });

  test("runs from the command line", async () => {
    const start = async () => {
      const run = Bun.spawn(
        [
          ...[process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "check"],
          ...["--channel", channelFolder, "--address", `${server.url.origin}/clock/1/`],
        ],
        { stdout: "pipe", stderr: "pipe" },
      );

      return { exitCode: await run.exited, stdout: await new Response(run.stdout).text() };
    };

    expect(await start()).toEqual({ exitCode: 1, stdout: "" });
    upload();
    expect(await start()).toEqual({ exitCode: 0, stdout: `${readRevision()} is complete and current\n` });
  });
});

describe("quilm publish", () => {
  const run = (...args: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([
      ...[process.execPath, join(import.meta.dir, "..", "src", "cli.ts")],
      ...args,
    ]);

    return { exitCode, stdout: stdout.toString().trim(), stderr: stderr.toString() };
  };

  const createArgs = () => [
    ...["publish", "--id", "org.example.clock", "--version", "1.0.1", "--entry", "Root.qml"],
    ...["--source", source, "--channel", channelFolder],
  ];

  test("prints the revision", () => {
    expect(run(...createArgs())).toMatchObject({ exitCode: 0, stdout: NESTED_REVISION });
    expect(run(...createArgs(), "Root.qml", "qmldir")).toMatchObject({ exitCode: 0, stdout: FLAT_REVISION });
    expect(run(...createArgs(), "--revision", "0123456789abcdef").stdout).toBe("0123456789abcdef");
  });

  test("fails with the reason", () => {
    expect(run("publish").exitCode).toBe(1);
    expect(run("publish").stderr).toContain("Usage");
    expect(run(...createArgs(), "--wrong").exitCode).toBe(1);
    expect(run(...createArgs(), "Gone.qml")).toMatchObject({ exitCode: 1, stdout: "" });
  });
});

test("isChannel uses the pattern of the launcher", () => {
  const [launcher] = readFileSync(join(import.meta.dir, "../qml/release.js"), "utf8").match(/\/\^\(https.+\/i/) ?? [];
  const [published] = readFileSync(join(import.meta.dir, "../src/channel.ts"), "utf8").match(/\/\^\(https.+\/i/) ?? [];

  expect(published).toBe(launcher as string);
  expect(isChannel("https://apps.example.org/clock/1/")).toBe(true);
  expect(isChannel("https://apps.example.org/clock/1")).toBe(false);
});
