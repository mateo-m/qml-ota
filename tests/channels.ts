import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

import { type Update, nameSignedFile, publishUpdate } from "../src/publish.js";
import { createKeyPair } from "../src/sign.js";
import { CODE, EXPLAINED } from "./explained.js";

/** What current.json names while a channel has no stable version. */
const NO_REVISION = "0".repeat(16);

export const REVISION = "0123456789abcdef";

const SILENT = Symbol("the server never answers");

const LATE = Symbol("the server sends the file after LATE_MS");

const LATE_MS = 400;

const GONE = Symbol("the server has no such file");

const LARGE_ANSWER_MB = 300;

const ENDLESS = Symbol("the server never stops to send");

const LATE_ENDLESS = Symbol("the server starts after LATE_MS, and never stops to send");

const COMPRESSED = Symbol("the server sends a small file that is large after Qt opens it");

type Answer =
  string | typeof SILENT | typeof LATE | typeof GONE | typeof ENDLESS | typeof LATE_ENDLESS | typeof COMPRESSED;

export const keys = createKeyPair();

export const otherKeys = createKeyPair();

const SIGNED = nameSignedFile(REVISION);

type SignedFile = { name: string; text: string };

type Signed = { signatures: Record<string, string>; files: SignedFile[] };

type Channel = {
  readonly version?: string;
  readonly revision?: string | undefined;
  /** Changes in the published files. */
  readonly files?: Readonly<Record<string, string>>;
  /** Answers of the server in place of the published files. */
  readonly answers?: Readonly<Record<string, Answer | readonly Answer[]>>;
  /** The folder with the app. */
  readonly app?: string;
  /** The private keys that sign the update. */
  readonly privateKeys?: readonly string[];
  /** The server of a signed update also has the files for launchers without a key. Other signed channels do not, so that no test passes with them. */
  readonly hasFiles?: boolean;
  /** What a hostile host does to the signed copy. */
  readonly damage?: (signed: Signed) => unknown;
  readonly update?: Partial<Update>;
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

const answerWith = (changes: Readonly<Record<string, unknown>>) => answer(JSON.stringify({ ...release, ...changes }));

const signed = (changes: Partial<Channel> = {}): Channel => ({ privateKeys: [keys.privateKey], ...changes });

const damaged = (damage: (signed: Signed) => unknown) => signed({ damage });

const findFile = ({ files }: Signed, name: string) => files.find((file) => file.name === name) as SignedFile;

const BROKEN = "import QtQuick 2.15\nItem { gone: 1 }\n";

const EVIL = root("Component.onCompleted: { origin = 'evil'; loaded = true }");

/** A channel without a stable version, whose only version goes to a part of the devices. */
const shared = (share: number) =>
  answerWith({ version: "0.0.0", revision: NO_REVISION, rollout: { version: "1.0.1", revision: REVISION, share } });

const signedChannels: Readonly<Record<string, Channel>> = {
  signed: signed(),
  "signed-for-all": signed({ hasFiles: true }),
  "signed-app": signed({ app: "signed-app" }),
  "unsigned-app": { app: "signed-app" },
  "signed-cases": signed({ app: "cases" }),
  "unsigned-cases": { app: "cases" },
  "signed-by-another-key": signed({ privateKeys: [otherKeys.privateKey] }),
  "signed-by-both-keys": signed({ privateKeys: [otherKeys.privateKey, keys.privateKey] }),
  "signed-late": signed({ answers: { [SIGNED]: LATE } }),
  "signed-silent": signed({ answers: { [SIGNED]: SILENT } }),
  "signed-gone": signed({ answers: { [SIGNED]: GONE } }),
  "signed-page": signed({ answers: { [SIGNED]: "<!doctype html>" } }),
  "signed-null": signed({ answers: { [SIGNED]: "null" } }),
  "signed-good-then-bad": signed({ answers: { [SIGNED]: [LATE, "{}"] } }),
  "signed-bad-then-good": signed({ answers: { [SIGNED]: ["{}", LATE] } }),
  "signed-evil-folder": signed({ answers: { [`${REVISION}/Root.qml`]: EVIL } }),
  "no-signatures": damaged((update) => (update.signatures = {})),
  "wrong-signature": damaged(({ signatures }) => (signatures[keys.publicKey] = "0".repeat(128))),
  "short-signature": damaged(
    ({ signatures }) => (signatures[keys.publicKey] = signatures[keys.publicKey]?.slice(2) ?? ""),
  ),
  "signature-of-another-key": damaged(({ signatures }) => {
    signatures[otherKeys.publicKey] = signatures[keys.publicKey] ?? "";
    delete signatures[keys.publicKey];
  }),
  "changed-file": damaged((update) => (findFile(update, "parts/Hand.qml").text += " ")),
  "changed-entry": damaged((update) => (findFile(update, "Root.qml").text = `,${EVIL}`)),
  "missing-file": damaged((update) => (update.files = update.files.filter(({ name }) => !name.startsWith("qmldir:")))),
  "extra-file": damaged((update) => update.files.unshift({ name: "Extra.qml", text: ",Item{}" })),
  "extra-entry": damaged((update) => update.files.push({ name: "Root.qml", text: `,${EVIL}` })),
  "other-order": damaged((update) => update.files.reverse()),
  "other-name": damaged((update) => (findFile(update, "parts/Hand.qml").name = "parts/Foot.qml")),
  "joined-names": damaged((update) => {
    const [first, second] = update.files as [SignedFile, SignedFile];

    first.name += `\n${new Bun.CryptoHasher("sha256").update(second.text).digest("hex")} ${second.name}`;
    update.files.splice(1, 1);
  }),
  "text-in-list": damaged((update) => update.files.forEach((file) => Object.assign(file, { text: [file.text] }))),
  "signed-compressed": signed({ answers: { [SIGNED]: COMPRESSED } }),
  "signed-many-files": damaged((update) => {
    for (let index = 0; index < 5000; index++) update.files.unshift({ name: `${index}.qml`, text: "," });
  }),
  "other-app": signed({ update: { id: "org.example.other" }, answers: { "current.json": JSON.stringify(release) } }),
  "other-version": signed({ answers: { "current.json": JSON.stringify({ ...release, version: "1.0.2" }) } }),
  "other-entry": signed({ files: { "Other.qml": EVIL }, update: { entry: "Other.qml" } }),
  "signed-broken": signed({ files: { "Root.qml": BROKEN } }),
  "signed-fails": signed({
    files: { "Root.qml": root("Timer { interval: 20; running: true; onTriggered: root.failed() }") },
  }),
  "signed-older": signed({ version: "0.9.9" }),
};

const channels: Readonly<Record<string, Channel>> = {
  ...signedChannels,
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
      "Root.qml": root("Timer { interval: 20; running: true; onTriggered: { root.failed(); root.loaded = true; } }"),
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
  "same-fails-late": {
    version: "1.0.0",
    files: {
      "Root.qml": root(
        "Component.onCompleted: loaded = true\n    Timer { interval: 100; running: true; onTriggered: root.failed() }",
      ),
    },
  },
  "rollout-silent": signed({
    answers: {
      "current.json": JSON.stringify({
        ...release,
        rollout: { version: "1.1.0", revision: "fedcba9876543210", share: 30 },
      }),
      [nameSignedFile("fedcba9876543210")]: SILENT,
      [SIGNED]: SILENT,
    },
  }),
  "newest-silent": signed({
    answers: {
      "current.json": JSON.stringify({
        ...release,
        rollout: { version: "1.1.0", revision: "fedcba9876543210", share: 99 },
      }),
      [nameSignedFile("fedcba9876543210")]: SILENT,
    },
  }),
  // The device with this code has the number 72 for this version.
  "inside-rollout": shared(73),
  "outside-rollout": shared(72),
  "test-device": {
    answers: {
      "current.json": GONE,
      "devices.json": JSON.stringify({
        id: release.id,
        api: 1,
        devices: { [CODE]: { version: "1.0.1", revision: REVISION } },
      }),
    },
  },
  "devices-silent": signed({ hasFiles: true, answers: { "current.json": LATE, "devices.json": SILENT } }),
  silent: answer(SILENT),
  endless: answer(ENDLESS),
  "late-endless": answer(LATE_ENDLESS),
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

const sendWithoutEnd = (onend = () => {}) => {
  let timer: Timer;
  const start = (controller: ReadableStreamDefaultController) => {
    timer = setInterval(() => controller.enqueue(" ".repeat(1000)), 10);
  };
  const cancel = () => {
    clearInterval(timer);
    onend();
  };

  return new Response(new ReadableStream({ start, cancel }));
};

/** What a test can do with a channel whose name starts with "live-". It starts empty, and its versions come one after another. */
const createLiveChannels = (folder: string) => {
  const requests = new Map<string, string[]>();
  /** The start of the paths with a wrong answer. Without a status, they get no answer. */
  const broken = new Map<string, { readonly path: string; readonly status: number }>();
  const late = new Set<string>();
  /** The open answers without an end. */
  const streams = new Map<string, number>();
  let count = 0;

  const publishLive = (name: string, options: URLSearchParams) => {
    const version = options.get("version") ?? "";
    const body = options.get("root");
    const source = join(folder, "source", `${name}-${count++}`);
    const more = Array.from({ length: Number(options.get("more")) }, (_, index): [string, string] => [
      `More${index}.qml`,
      `import QtQuick 2.15\nItem { z: ${index} }\n`,
    ]);
    const library = options.get("library");
    const title = readFileSync(join(testsFolder, "app", "Title.qml"), "utf8").replace(
      "{",
      `{ objectName: "${options.get("files") ?? version}";`,
    );

    createSource("app", source, {
      ...Object.fromEntries(more),
      "Title.qml": title,
      ...(body === null ? {} : { "Root.qml": root(body) }),
      ...(library === null
        ? {}
        : {
            "library.js": `.pragma library\nvar text = "${library}";\n`,
            "Title.qml": 'import QtQuick 2.15\nimport "library.js" as Library\nText { text: Library.text }\n',
          }),
    });

    const channelFolder = join(folder, "site", name);
    const { revision } = publishUpdate({
      ...{ id: options.get("id") ?? release.id, version, entry: "Root.qml", source, channelFolder },
      privateKeys: options.has("signed") ? [keys.privateKey] : [],
    });

    if (options.has("without-parts")) rmSync(join(channelFolder, `${revision}.parts.json`));

    if (options.has("damaged-list")) writeFileSync(join(channelFolder, `${revision}.parts.json`), "{");

    if (options.has("damaged")) {
      const list = JSON.parse(readFileSync(join(channelFolder, `${revision}.parts.json`), "utf8")) as {
        files: { hash: string }[];
      };

      writeFileSync(join(channelFolder, "parts", `${list.files.at(-1)?.hash}.json`), '",Item{}"');
    }

    return revision;
  };

  const actions: Readonly<Record<string, (name: string, options: URLSearchParams) => string>> = {
    publish: publishLive,
    write: (name, options) => {
      writeFileSync(join(folder, "site", name, options.get("path") ?? ""), options.get("text") ?? "");

      return "written";
    },
    off: (name) => {
      rmSync(join(folder, "site", name, "current.json"));

      return "off";
    },
    down: (name, options) => {
      broken.set(name, { path: options.get("path") ?? "", status: Number(options.get("status") ?? 503) });

      return "down";
    },
    up: (name) => (broken.delete(name), "up"),
    late: (name) => (late.add(name), "late"),
    endless: (name) => (streams.set(name, 0), "endless"),
    streams: (name) => String(streams.get(name)),
    requests: (name) => {
      const paths = requests.get(name) ?? [];

      requests.delete(name);

      return JSON.stringify(paths);
    },
  };

  return async ({ pathname, search, searchParams }: URL) => {
    const [, name = "", ...rest] = pathname.split("/");
    const path = rest.join("/");
    const action = name.startsWith("live-") ? actions[path] : undefined;

    if (action) return new Response(action(name, searchParams));
    requests.set(name, [...(requests.get(name) ?? []), path + search.replace(/^\?check=\d+$/, "")]);
    if (late.has(name) && path.startsWith("parts/")) await Bun.sleep(LATE_MS);

    const open = streams.get(name);

    if (open !== undefined && path.startsWith("parts/")) {
      streams.set(name, open + 1);
      // The first part is a damaged one, and the launcher gets it while the others are open.
      if (open > 0) return sendWithoutEnd(() => streams.set(name, (streams.get(name) ?? 0) - 1));
      await Bun.sleep(LATE_MS);
      streams.set(name, (streams.get(name) ?? 0) - 1);

      return new Response('"damaged"');
    }

    const { path: start, status } = broken.get(name) ?? {};

    if (start === undefined || !path.startsWith(start)) return null;

    return status ? new Response("Down", { status }) : await Promise.withResolvers<Response>().promise;
  };
};

const createSource = (from: string, folder: string, files: Readonly<Record<string, string>>) => {
  cpSync(join(testsFolder, from), folder, { recursive: true });

  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
};

const publishChannel = (folder: string, name: string, channel: Channel) => {
  const source = join(folder, "source", name);

  createSource(channel.app ?? "app", source, channel.files ?? {});

  const published = publishUpdate({
    id: release.id,
    version: channel.version ?? release.version,
    revision: "revision" in channel ? channel.revision : REVISION,
    entry: "Root.qml",
    source,
    channelFolder: join(folder, "site", name),
    privateKeys: channel.privateKeys,
    ...channel.update,
  });

  if (!channel.privateKeys) return;
  if (!channel.hasFiles) rmSync(published.folder, { recursive: true });
  if (!channel.damage) return;

  const path = join(folder, "site", name, SIGNED);
  const signed = JSON.parse(readFileSync(path, "utf8")) as Signed;

  channel.damage(signed);
  writeFileSync(path, JSON.stringify(signed));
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

  for (const [name, files] of Object.entries({ works: {}, broken: { "Root.qml": BROKEN } })) {
    const source = join(folder, "source", `old-property-${name}`);

    createSource("app", source, files);
    publishUpdate({
      ...property,
      privateKeys: [keys.privateKey],
      source,
      channelFolder: join(site, `old-property-${name}`),
    });
  }

  const rollout = { version: "1.1.0", revision: "f".repeat(24), share: 99 };

  // The name starts with "live-", so that a test can read the requests.
  for (const [name, stable] of Object.entries({
    "live-old-first": { version: "0.0.0", revision: NO_REVISION },
    "live-old-second": JSON.parse(readFileSync(join(site, "old-property-works", "current.json"), "utf8")) as object,
  })) {
    cpSync(join(site, "old-property-works"), join(site, name), { recursive: true });
    writeFileSync(join(site, name, "current.json"), JSON.stringify({ id: release.id, api: 1, ...stable, rollout }));
  }

  for (const [name, files] of Object.entries({ works: {}, broken: { "App.qml": BROKEN } })) {
    const channelFolder = join(site, `old-signals-${name}`);
    const source = join(folder, "source", `old-signals-${name}`);
    const installed = join(folder, "installed", `old-signals-${name}`);
    const channel = `${address}/old-signals-${name}/`;

    createSource("old-launchers/signals", source, files);
    publishUpdate({ ...signals, privateKeys: [keys.privateKey], source, channelFolder });
    // An app with such a launcher writes this file next to current.json.
    writeFileSync(join(channelFolder, "newest.txt"), REVISION);

    createSource("old-launchers/signals", installed, {
      "build.js": `.pragma library\nvar version = "${installedVersion}";\nvar updatesUrl = "${channel}";\n`,
    });
  }
};

/** Makes the installed apps, the channels, and a server for them. `onLargeAnswer` runs when the whole large answer to a report is sent. */
export const createChannels = (folder: string, onLargeAnswer = () => {}) => {
  const site = join(folder, "site");
  const answers = new Map<string, Answer | Answer[]>();
  const removed = new Set<string>();
  const reports = new Map<string, unknown[]>();

  // It never ends. Qt goes on reading an answer that the launcher stopped, so only the memory of the app shows the difference. Without the pause, Qt reads too fast to stop.
  const sendLargeAnswer = (onsent: () => void) => {
    let timer: Timer;
    let left = LARGE_ANSWER_MB;
    const start = (controller: ReadableStreamDefaultController) => {
      timer = setInterval(() => {
        controller.enqueue(new Uint8Array(1_000_000));
        left -= 1;
        if (left > 0) return;
        clearInterval(timer);
        onsent();
      }, 10);
    };

    return new Response(new ReadableStream({ start, cancel: () => clearInterval(timer) }));
  };

  rmSync(folder, { recursive: true, force: true });

  for (const [name, channel] of Object.entries(channels)) {
    publishChannel(folder, name, channel);
    for (const [path, value] of Object.entries(channel.answers ?? {})) {
      answers.set(`/${name}/${path}`, Array.isArray(value) ? [...(value as readonly Answer[])] : (value as Answer));
    }
  }

  const answerLive = createLiveChannels(folder);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const address = new URL(request.url);
      const live = await answerLive(address);

      if (live) return live;

      const { pathname } = address;
      const [, channel = "", action] = pathname.split("/");
      const known = answers.get(pathname);
      const answer = Array.isArray(known) ? (known.shift() ?? GONE) : known;

      if (channel === "reports") {
        if (request.method !== "POST") return Response.json(reports.get(pathname) ?? []);

        const report: unknown = await request.json();

        // Two reports can arrive at the same time, so nothing may wait between this read and the write.
        reports.set(pathname, [...(reports.get(pathname) ?? []), report]);
        if (pathname.includes("silent")) return await Promise.withResolvers<Response>().promise;
        if (pathname.includes("large")) {
          return sendLargeAnswer(() => {
            onLargeAnswer();
            reports.get(pathname)?.push("sent");
          });
        }

        return new Response(null, { status: pathname.includes("refused") ? 404 : 204 });
      }

      if (action === "remove") {
        removed.add(channel);

        return new Response("Removed");
      }

      if (answer === COMPRESSED)
        return new Response(gzipSync(Buffer.alloc(17_000_000, " ")), { headers: { "Content-Encoding": "gzip" } });
      if (answer === LATE_ENDLESS) await Bun.sleep(LATE_MS);
      if (answer === ENDLESS || answer === LATE_ENDLESS) return sendWithoutEnd();
      if (answer === SILENT) return await Promise.withResolvers<Response>().promise;
      if (answer === LATE) await Bun.sleep(LATE_MS);

      const file = Bun.file(join(site, pathname));

      if (answer === GONE || removed.has(channel) || (typeof answer !== "string" && !(await file.exists()))) {
        return new Response("Not found", { status: 404 });
      }

      return new Response(typeof answer === "string" ? answer : file);
    },
  });

  for (const app of [
    join(folder, "installed", "app"),
    join(folder, "installed", "without-store"),
    join(site, "hosted"),
  ]) {
    createSource("app", app, {});
    cpSync(join(testsFolder, "..", "qml"), join(app, "ota"), { recursive: true });
  }

  // As on a device whose Qt has no QtQuick.LocalStorage.
  rmSync(join(folder, "installed", "without-store", "ota", "kept"), { recursive: true });

  publishForOldLaunchers(folder, server.url.origin);
  cpSync(join(testsFolder, "qml"), join(folder, "tests"), { recursive: true });
  writeFileSync(
    join(folder, "tests", "server.js"),
    `.pragma library\nvar address = "${server.url.origin}";\nvar revision = "${REVISION}";\nvar key = "${keys.publicKey}";\nvar otherKey = "${otherKeys.publicKey}";\nvar code = "${CODE}";\nvar explained = ${JSON.stringify(EXPLAINED)};\n`,
  );

  return server;
};
