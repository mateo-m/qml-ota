import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

import { CURRENT, readRelease, writeRelease } from "./current.js";
import { qmlFolder } from "./index.js";
import { nameSignedFile } from "./publish.js";

const MOST_MS = 60_000;

const OPENED = "quilm: the update opened";

// Since Qt 6.10, Qt prints this for each WorkerScript. The launcher has one only for a signed update.
const WORKER_MESSAGE = "QObject::connect(QJSEngine, QtObject): invalid nullptr parameter";

const QT_MESSAGE = /^Q[A-Z]+ *: \S+\(\) ?/;

type Launch = { readonly folder: string; readonly channel: string; readonly id: string; readonly entry: string };

const findRunner = () =>
  Bun.which("qmltestrunner", {
    PATH: process.env.QT_BIN ?? ["/usr/lib/qt5/bin", "/usr/lib/qt6/bin", process.env.PATH].join(delimiter),
  });

const createLauncher = ({ channel, id, entry }: Launch, publicKeys: readonly string[]) => `import QtQuick 2.15
import QtTest 1.15
import ${JSON.stringify(pathToFileURL(qmlFolder).href)} as Ota

Item {
    width: 1280
    height: 720

    QtObject {
        id: saved

        property string otaFailures
    }

    Ota.UpdateLoader {
        id: loader

        anchors.fill: parent
        applicationId: ${JSON.stringify(id)}
        channel: ${JSON.stringify(channel)}
        version: "0.0.0"
        revision: "none"
        entry: Qt.resolvedUrl(${JSON.stringify(entry)})
        publicKeys: ${JSON.stringify(publicKeys)}
        settings: saved
        settingsReady: true
    }

    TestCase {
        name: "check"
        when: windowShown

        function test_open() {
            loader.start();
            tryVerify(function () { return loader.ready || loader.phase === "error"; }, 55000);
            // No signal tells that an app has asked for all its files.
            wait(1500);
            if (loader.isUpdate) console.info(${JSON.stringify(OPENED)});
        }
    }
}
`;

const ADDRESSES = [
  // The publisher puts the path at the end of the code, and Qt puts the line after it.
  /data:,.*(?:\/\/|%2F%2F)([\w./-]+)(?=:\d)/g,
  /http:\/\/127\.0\.0\.1:\d+\/channel\/[a-f0-9]+\/([\w./-]+)(?=:\d)/g,
];

/** Writes each address as the path of its file without a line, because the two updates have other addresses and lines. */
const readMessages = (output: string) => {
  const lines = output.split(/\r?\n/).filter((line) => QT_MESSAGE.test(line) && !line.includes(WORKER_MESSAGE));

  return [
    ...new Set(
      lines.map((line) =>
        ADDRESSES.reduce((text, address) => text.replace(address, "$1"), line.replace(QT_MESSAGE, ""))
          .replace(/(data:|http:\/\/127\.0\.0\.1:\d+\/channel\/)\S*/g, "a file")
          .replace(/(\.\w+)(:\d+)+/g, "$1"),
      ),
    ),
  ];
};

const launch = async (runner: string, options: Launch, name: string, publicKeys: readonly string[]) => {
  const file = join(options.folder, `tst_${name}.qml`);

  writeFileSync(file, createLauncher(options, publicKeys));

  const run = Bun.spawn([runner, "-input", file], {
    cwd: options.folder,
    env: {
      QT_QPA_PLATFORM: "offscreen",
      QT_QUICK_BACKEND: "software",
      QT_ASSUME_STDERR_HAS_CONSOLE: "1",
      ...process.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: MOST_MS,
    windowsHide: true,
  });
  const [output, errors] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);

  return {
    output: output + errors,
    isOpen: output.includes(OPENED),
    messages: readMessages(output).filter((message) => message !== OPENED),
  };
};

/** An older publisher wrote no record of each revision, and then only `current.json` can name this one. */
const findRecord = (channelFolder: string, revision: string) => {
  for (const name of [`${revision}.json`, CURRENT]) {
    const path = join(channelFolder, name);
    const file = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { readonly id: string }) : null;
    const release = readRelease(file);

    if (file && release?.revision === revision) return { id: file.id, release };
  }

  throw new Error(`There is no ${revision}.json in ${channelFolder}. Publish this version again`);
};

/**
 * Opens the signed update and the same files without a signature in Qt, and compares them.
 * It gives the lines to show, and it throws when only the signed update does not open.
 */
export const openSignedUpdate = async (channelFolder: string, revision: string): Promise<string[]> => {
  const signedFile = join(channelFolder, nameSignedFile(revision));

  if (!existsSync(signedFile)) return [];

  const runner = findRunner();

  if (!runner)
    return ["The signed app was not opened, because qmltestrunner of Qt is not here. Set QT_BIN to its folder."];

  const { signatures, files } = JSON.parse(readFileSync(signedFile, "utf8")) as {
    signatures: object;
    files: { name: string }[];
  };
  const { id, release } = findRecord(channelFolder, revision);
  const entry = files.at(-1)?.name ?? "";
  const folder = mkdtempSync(join(tmpdir(), "quilm-check-"));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const name = new URL(url).pathname.replace("/channel/", "");

      // The one of the channel can name another version than this one.
      if (name === CURRENT) return new Response(writeRelease(id, release));

      const file = Bun.file(join(channelFolder, name));

      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });

  try {
    writeFileSync(
      join(folder, entry),
      "import QtQuick 2.15\nItem {\n    property var saved\n    property string version\n    property bool loaded: true\n}\n",
    );

    const options = { folder, channel: `${server.url.origin}/channel/`, id, entry };
    const [signed, unsigned] = await Promise.all([
      launch(runner, options, "signed", Object.keys(signatures)),
      launch(runner, options, "unsigned", []),
    ]);

    const version = /^Config: .*\bQt ((?:5\.15|[6-9]|\d\d)\.\S+)/m.exec(signed.output)?.[1];

    if (!version)
      return [
        `The signed app was not opened, because ${runner} is older than Qt 5.15 or does not start. Set QT_BIN to the folder of the Qt of your app.`,
      ];

    if (!unsigned.isOpen) {
      return [
        `The app does not open in Qt ${version} on this computer, also without a signature. So the signed app was not checked. QT_BIN is the folder of Qt.`,
        ...unsigned.messages.slice(0, 5),
      ];
    }

    const messages = signed.messages.filter((message) => !unsigned.messages.includes(message));

    if (!signed.isOpen)
      throw new Error(["The app opens without a signature, and the signed app does not:", ...messages].join("\n"));

    return messages.length > 0
      ? [`Warning: only the signed app reports this in Qt ${version}:`, ...messages]
      : [`The signed app opens in Qt ${version}.`];
  } finally {
    await server.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
};
