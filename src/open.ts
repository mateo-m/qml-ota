import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";

import { qmlFolder } from "./index.js";
import { nameSignedFile } from "./publish.js";

const MOST_MS = 60_000;

const OPENED = "qml-ota: the update opened";

const QT_MESSAGE = /^Q[A-Z]+ *: \S+\(\) ?/;

type Launch = { readonly folder: string; readonly channel: string; readonly id: string; readonly entry: string };

const findRunner = () => Bun.which("qmltestrunner", { PATH: process.env.QT5_BIN ?? `/usr/lib/qt5/bin${delimiter}${process.env.PATH}` });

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
  const lines = output.split(/\r?\n/).filter((line) => QT_MESSAGE.test(line));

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
    env: { QT_QPA_PLATFORM: "offscreen", QT_ASSUME_STDERR_HAS_CONSOLE: "1", ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: MOST_MS,
    windowsHide: true,
  });
  const [output, errors] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);

  return { output: output + errors, isOpen: output.includes(OPENED), messages: readMessages(output).filter((message) => message !== OPENED) };
};

/**
 * Opens the signed update and the same files without a signature in Qt 5.15, and compares them.
 * It gives the lines to show, and it throws when only the signed update does not open.
 */
export const openSignedUpdate = async (channelFolder: string, revision: string): Promise<string[]> => {
  const signedFile = join(channelFolder, nameSignedFile(revision));

  if (!existsSync(signedFile)) return [];

  const runner = findRunner();

  if (!runner) return ["The signed app was not opened, because qmltestrunner of Qt 5.15 is not here. Set QT5_BIN to its folder."];

  const { signatures, files } = JSON.parse(readFileSync(signedFile, "utf8")) as { signatures: object; files: { name: string }[] };
  const { id } = JSON.parse(readFileSync(join(channelFolder, "current.json"), "utf8")) as { id: string };
  const entry = files.at(-1)?.name ?? "";
  const folder = mkdtempSync(join(tmpdir(), "qml-ota-check-"));
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const file = Bun.file(join(channelFolder, new URL(url).pathname.replace("/channel/", "")));

      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });

  try {
    writeFileSync(join(folder, entry), "import QtQuick 2.15\nItem {\n    property var saved\n    property string version\n    property bool loaded: true\n}\n");

    const options = { folder, channel: `${server.url.origin}/channel/`, id, entry };
    const [signed, unsigned] = await Promise.all([
      launch(runner, options, "signed", Object.keys(signatures)),
      launch(runner, options, "unsigned", []),
    ]);

    if (!/Qt 5\.15/.test(signed.output)) return [`The signed app was not opened, because ${runner} is not of Qt 5.15 or does not start. Set QT5_BIN to the folder of Qt 5.15.`];

    if (!unsigned.isOpen) {
      return ["The app does not open on this computer, also without a signature. So the signed app was not checked.", ...unsigned.messages.slice(0, 5)];
    }

    const messages = signed.messages.filter((message) => !unsigned.messages.includes(message));

    if (!signed.isOpen) throw new Error(["The app opens without a signature, and the signed app does not:", ...messages].join("\n"));

    return messages.length > 0 ? ["Warning: only the signed app reports this:", ...messages] : ["The signed app opens."];
  } finally {
    await server.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
};
