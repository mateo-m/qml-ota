import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { publishUpdate } from "../src/publish.js";

export const REVISION = "0123456789abcdef";

const SILENT = Symbol("the server never answers");

const LATE = Symbol("the server sends the file after LATE_MS");

const LATE_MS = 400;

const GONE = Symbol("the server has no such file");

type Answer = string | typeof SILENT | typeof LATE | typeof GONE;

type Channel = {
  readonly version?: string;
  readonly revision?: string | undefined;
  /** Changes in the published files. */
  readonly files?: Readonly<Record<string, string>>;
  /** Answers of the server in place of the published files. */
  readonly answers?: Readonly<Record<string, Answer>>;
};

const root = (body: string) => `import QtQuick 2.15
FocusScope {
    id: root
    property var saved
    property string version
    property string origin
    property bool loaded: false
    signal failed()
    ${body}
}
`;

const release = { id: "org.example.clock", api: 1, version: "1.0.1", revision: REVISION };

const answer = (current: Answer): Channel => ({ answers: { "current.json": current } });

const answerWith = (changes: Readonly<Record<string, unknown>>) =>
  answer(JSON.stringify({ ...release, ...changes }));

const channels: Readonly<Record<string, Channel>> = {
  newer: {},
  "content-hash": { revision: undefined },
  removed: {},
  older: { version: "0.9.9" },
  same: { version: "1.0.0" },
  "two-digits": { version: "1.0.10" },
  broken: { files: { "Root.qml": "Item {" } },
  "missing-part": { answers: { [`${REVISION}/parts/Hand.qml`]: GONE } },
  stopped: { answers: { [`${REVISION}/Root.qml`]: SILENT } },
  "stopped-part": { answers: { [`${REVISION}/parts/Hand.qml`]: SILENT } },
  dead: { files: { "Root.qml": root("") } },
  "reports-failure": {
    files: { "Root.qml": root("Timer { interval: 20; running: true; onTriggered: root.failed() }") },
  },
  "fails-then-loads": {
    files: {
      "Root.qml": root(
        "Timer { interval: 20; running: true; onTriggered: { root.failed(); root.loaded = true; } }",
      ),
    },
  },
  "cannot-create": { files: { "Root.qml": root("required property int never") } },
  large: { files: { "Root.qml": root("Repeater { model: 20000; Item {} }") } },
  "fails-late": {
    files: {
      "Root.qml": root(
        "Component.onCompleted: loaded = true\n    Timer { interval: 100; running: true; onTriggered: root.failed() }",
      ),
    },
  },
  silent: answer(SILENT),
  late: answer(LATE),
  gone: answer(GONE),
  empty: answer(""),
  page: answer("<!doctype html>"),
  nothing: answer("null"),
  "wrong-id": answerWith({ id: "org.example.other" }),
  "wrong-api": answerWith({ api: 2 }),
  "wrong-version": answerWith({ version: "1.1" }),
  "version-in-list": answerWith({ version: ["1.0.1"] }),
  "wrong-revision": answerWith({ revision: "../0123456789abcdef" }),
  "revision-in-list": answerWith({ revision: [REVISION] }),
  "short-revision": answerWith({ revision: REVISION.slice(1) }),
  "long-revision": answerWith({ revision: "a".repeat(65) }),
  "too-long": answerWith({ notes: "a".repeat(1024) }),
};

const testsFolder = import.meta.dir;

const createSource = (from: string, folder: string, files: Readonly<Record<string, string>>) => {
  cpSync(join(testsFolder, from), folder, { recursive: true });

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
};

const publishChannel = (folder: string, name: string, channel: Channel) => {
  const source = join(folder, "source", name);

  createSource("app", source, channel.files ?? {});
  publishUpdate({
    id: release.id,
    version: channel.version ?? release.version,
    revision: "revision" in channel ? channel.revision : REVISION,
    entry: "Root.qml",
    source,
    channelFolder: join(folder, "site", name),
  });
};

/** The launchers of the first two apps, in front of channels that this publisher writes. */
const publishForOldLaunchers = (folder: string, address: string) => {
  const oldFolder = join(folder, "installed", "old");
  const site = join(folder, "site");
  const installedVersion = "fedcba9876543210";
  const property = { id: release.id, version: "1.0.1", entry: "Root.qml" };
  const signals = { id: release.id, version: "1.0.0", entry: "App.qml", revision: REVISION };

  cpSync(join(testsFolder, "old-launchers"), oldFolder, { recursive: true });
  cpSync(join(testsFolder, "app"), join(oldFolder, "property"), {
    recursive: true,
    filter: (path) => !path.endsWith("main.qml"),
  });

  for (const [name, files] of Object.entries({ works: {}, broken: { "Root.qml": "Item {" } })) {
    const source = join(folder, "source", `old-property-${name}`);

    createSource("app", source, files);
    publishUpdate({ ...property, source, channelFolder: join(site, `old-property-${name}`) });
  }

  for (const [name, files] of Object.entries({ works: {}, broken: { "App.qml": "Item {" } })) {
    const channelFolder = join(site, `old-signals-${name}`);
    const source = join(folder, "source", `old-signals-${name}`);
    const installed = join(folder, "installed", `old-signals-${name}`);
    const channel = `${address}/old-signals-${name}/`;

    createSource("old-launchers/signals", source, files);
    publishUpdate({ ...signals, source, channelFolder });
    // An app with such a launcher writes this file next to current.json.
    writeFileSync(join(channelFolder, "newest.txt"), REVISION);

    createSource("old-launchers/signals", installed, {
      "build.js": `.pragma library\nvar version = "${installedVersion}";\nvar updatesUrl = "${channel}";\n`,
    });
  }
};

/** Makes the installed apps, the channels, and a server for them. */
export const createChannels = (folder: string) => {
  const site = join(folder, "site");
  const answers = new Map<string, Answer>();
  const removed = new Set<string>();

  rmSync(folder, { recursive: true, force: true });

  for (const [name, channel] of Object.entries(channels)) {
    publishChannel(folder, name, channel);
    for (const [path, value] of Object.entries(channel.answers ?? {})) {
      answers.set(`/${name}/${path}`, value);
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const { pathname } = new URL(url);
      const [, channel = "", action] = pathname.split("/");
      const answer = answers.get(pathname);

      if (action === "remove") {
        removed.add(channel);

        return new Response("Removed");
      }

      if (answer === SILENT) return await Promise.withResolvers<Response>().promise;
      if (answer === LATE) await Bun.sleep(LATE_MS);

      const file = Bun.file(join(site, pathname));

      if (answer === GONE || removed.has(channel) || !(await file.exists())) {
        return new Response("Not found", { status: 404 });
      }

      return new Response(typeof answer === "string" ? answer : file);
    },
  });

  for (const app of [join(folder, "installed", "app"), join(site, "hosted")]) {
    createSource("app", app, {});
    cpSync(join(testsFolder, "..", "qml"), join(app, "ota"), { recursive: true });
  }

  publishForOldLaunchers(folder, server.url.origin);
  cpSync(join(testsFolder, "qml"), join(folder, "tests"), { recursive: true });
  writeFileSync(
    join(folder, "tests", "server.js"),
    `.pragma library\nvar address = "${server.url.origin}";\nvar revision = "${REVISION}";\n`,
  );

  return server;
};
