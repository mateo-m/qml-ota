import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { explainSharedDomain } from "../src/channel.js";
import { checkWholeChannel } from "../src/check.js";
import { type Update, checkChannel, isChannel, publishUpdate } from "../src/index.js";
import { listFiles } from "../src/publish.js";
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
      [first.revision, `${first.revision}.json`, `${first.revision}.parts.json`, "current.json", "parts"].sort(),
    );
  });

  test("has the same parts as the version before it, except for the file that changed", () => {
    const readParts = (revision: string) =>
      JSON.parse(readFileSync(join(channelFolder, `${revision}.parts.json`), "utf-8")) as {
        signatures: object;
        files: { name: string; hash: string }[];
      };

    write("Root.qml", 'import QtQuick 2.15\nimport "parts"\nHand { Foot {} }\n');
    write("parts/Foot.qml", "import QtQuick 2.15\nItem {}\n");
    write("parts/qmldir", "Hand 1.0 Hand.qml\nFoot 1.0 Foot.qml\n");

    const first = readParts(publish().revision);

    write("parts/Hand.qml", "import QtQuick 2.15\nItem { width: 2 }\n");
    // This file comes before the others, so all positions change.
    write("About.qml", "import QtQuick 2.15\nItem {}\n");

    const second = readParts(publish({ version: "1.0.2" }).revision);
    const hashes = new Map(first.files.map(({ name, hash }) => [name, hash]));

    expect(first.signatures).toEqual({});
    expect(first.files.at(-1)?.name).toBe("Root.qml");
    expect(second.files.filter(({ name, hash }) => hashes.get(name) !== hash).map(({ name }) => name)).toEqual([
      "About.qml",
      "parts/Hand.qml",
    ]);
    for (const { hash } of second.files) expect(existsSync(join(channelFolder, "parts", `${hash}.json`))).toBe(true);
  });

  test("never writes into a part that a launcher can read at this moment", () => {
    publish();

    const [part = ""] = readdirSync(join(channelFolder, "parts"));
    const path = join(channelFolder, "parts", part);
    const open = join(channelFolder, "open.json");
    const text = readFileSync(path, "utf-8");

    linkSync(path, open);
    writeFileSync(path, "half");
    publish();

    expect(readFileSync(path, "utf-8")).toBe(text);
    expect(readFileSync(open, "utf-8")).toBe("half");
  });

  test("says why a launcher cannot keep it on the device", () => {
    write("Root.qml", 'import QtQuick 2.15\nItem { WorkerScript { source: "a.js" } }\n');

    const { revision, keepProblem } = publish();

    expect(keepProblem).toContain("Root.qml, line 2: a signed update cannot have a WorkerScript");
    expect(existsSync(join(channelFolder, `${revision}.parts.json`))).toBe(false);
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
    cpSync(channelFolder, served, { recursive: true, filter: (path) => !path.endsWith("current.json") });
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

  describe("of the whole channel", () => {
    const checkAll = () => checkWholeChannel({ channelFolder, channel: `${server.url.origin}/clock/1/` });

    test("counts the files of all versions", async () => {
      upload();
      expect(await checkAll()).toBe(listFiles(channelFolder).length);
    });

    test("names a file of an older version that is not there", async () => {
      const [older] = readdirSync(channelFolder).filter((name) => /^[a-f0-9]+$/.test(name) && name !== readRevision());

      upload();
      rmSync(join(served, `${older}`, "Root.qml"));
      expect(await checkHost()).toMatchObject({ isCurrent: true });
      await expect(checkAll()).rejects.toThrow(`same channel:\n${older}/Root.qml: status 404`);
    });

    test("names current.json that the host does not have yet", async () => {
      upload();
      rmSync(join(served, "current.json"));
      await expect(checkAll()).rejects.toThrow("same channel:\ncurrent.json: status 404");
    });

    test("names every file when the host does not answer", async () => {
      await server.stop(true);

      const error = await checkAll().then(String, String);

      expect(error.split("\n")).toHaveLength(listFiles(channelFolder).length + 2);
      expect(error).toContain("\ndevices.json: ");
    });

    test("names test devices that only the host has", async () => {
      upload();
      writeFileSync(join(served, "devices.json"), "{}");
      await expect(checkAll()).rejects.toThrow("devices.json: status 200 in place of 404");
    });

    test("does not take a folder without a version", async () => {
      await expect(
        checkWholeChannel({ channelFolder: source, channel: `${server.url.origin}/clock/1/` }),
      ).rejects.toThrow("There is no version in");
    });
  });

  test("does not take an address that the launcher refuses", async () => {
    await expect(checkChannel({ channelFolder, channel: server.url.origin })).rejects.toThrow("Invalid channel");
  });

  test("runs from the command line", async () => {
    const start = async (...args: string[]) => {
      const run = Bun.spawn(
        [
          ...[process.execPath, join(import.meta.dir, "..", "src", "cli.ts"), "check"],
          ...["--channel", channelFolder, "--address", `${server.url.origin}/clock/1/`, ...args],
        ],
        { stdout: "pipe", stderr: "pipe" },
      );

      return { exitCode: await run.exited, stdout: await new Response(run.stdout).text() };
    };

    expect(await start()).toEqual({ exitCode: 1, stdout: "" });
    expect(await start("--all")).toEqual({ exitCode: 1, stdout: "" });
    upload();
    expect(await start()).toEqual({ exitCode: 0, stdout: `${readRevision()} is complete and current\n` });
    expect((await start("--all")).stdout).toBe(
      `The host serves the same channel. All ${listFiles(channelFolder).length} files are equal.\n`,
    );
    expect(await start("--all", "--revision", readRevision())).toEqual({ exitCode: 1, stdout: "" });
  });

  test("explains a shared domain with the first version, and not with the next one", async () => {
    const start = async () => {
      const run = Bun.spawn(
        [
          ...[process.execPath, "--preload", join(folder, "host.ts"), join(import.meta.dir, "..", "src", "cli.ts")],
          ...["check", "--channel", channelFolder, "--address", "https://acme.github.io/clock/1/"],
        ],
        { stdout: "ignore", stderr: "pipe" },
      );

      expect(await run.exited).toBe(0);

      return await new Response(run.stderr).text();
    };

    writeFileSync(
      join(folder, "host.ts"),
      `const { fetch } = globalThis;\nglobalThis.fetch = (address, options) => fetch(address.replace("https://acme.github.io", "${server.url.origin}"), options);\n`,
    );
    upload();
    expect(await start()).toBe("");
    rmSync(channelFolder, { recursive: true });
    publish();
    upload();
    expect(await start()).toContain("depend on github.io until");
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

describe("explainSharedDomain", () => {
  test("names the domain that many customers of a host share", () => {
    expect(explainSharedDomain("https://Acme.GitHub.io/updates/clock/1/")).toStartWith(
      "Installed apps keep the address acme.github.io, so they depend on github.io until",
    );
    expect(explainSharedDomain("https://pub-0123.r2.dev/clock/")).toContain("depend on r2.dev until");
    expect(explainSharedDomain("https://acme.s3.eu-west-3.amazonaws.com/clock/")).toContain(
      "depend on amazonaws.com until",
    );
  });

  test("says nothing about a domain that can move", () => {
    expect(explainSharedDomain("https://updates.example.org/clock/")).toBeNull();
    expect(explainSharedDomain("https://not-github.io/clock/")).toBeNull();
    expect(explainSharedDomain("http://127.0.0.1:8000/clock/")).toBeNull();
  });
});
