import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createKeyPair, publishUpdate } from "../src/index.js";

const folder = mkdtempSync(join(tmpdir(), "quilm-open-"));

const site = join(folder, "site");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: ({ url }) => new Response(Bun.file(join(site, new URL(url).pathname))),
});

const { privateKey } = createKeyPair();

afterAll(async () => {
  await server.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

/** The folder of Qt. With only a Python that has Qt, it is a folder with a script of the same name. */
const findQt = () => {
  const python = process.env.QT_PYTHON;

  if (!python) return process.env.QT_BIN ?? "/usr/lib/qt5/bin";

  const bin = join(folder, "bin");
  const tool = join(import.meta.dir, "qmltestrunner.py");

  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "qmltestrunner.cmd"), `@"${python}" "${tool}" %*\r\n`);
  writeFileSync(join(bin, "qmltestrunner"), `#!/bin/sh\nexec "${python}" "${tool}" "$@"\n`, { mode: 0o755 });

  return bin;
};

type Options = {
  readonly version?: string;
  readonly qt?: string;
  readonly privateKeys?: string[];
  readonly share?: number;
  readonly hasRecord?: boolean;
};

const check = async (name: string, body: string, options: Options = {}) => {
  const { version = "1.0.1" } = options;
  const source = join(folder, "source", name, version);
  const channelFolder = join(site, name);

  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "data.json"), "1");
  writeFileSync(
    join(source, "Root.qml"),
    `import QtQuick 2.15\nItem {\nid: root\nproperty var saved\nproperty string version\nproperty bool loaded: false\n${body}\n}\n`,
  );

  const { revision } = publishUpdate({
    id: "org.example.clock",
    version,
    entry: "Root.qml",
    source,
    channelFolder,
    privateKeys: options.privateKeys ?? [privateKey],
    share: options.share,
  });

  if (options.hasRecord === false) rmSync(join(channelFolder, `${revision}.json`));

  const command = ["check", "--channel", channelFolder, "--address", `${server.url.origin}/${name}/`];
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), ...command], {
    env: { ...process.env, QT_BIN: options.qt ?? findQt() },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);

  expect(run.exitCode === 0 ? stdout : "is complete and current").toContain("is complete and current");

  return { exitCode: await run.exited, stderr: stderr.trim() };
};

const START = "Component.onCompleted: loaded = true";

// The address of a request is a documented limit: its status is 0 in a signed app.
const FAILS = `Component.onCompleted: {
    var request = new XMLHttpRequest();
    request.onreadystatechange = function () {
        if (request.readyState !== XMLHttpRequest.DONE) return;
        if (request.status === 200) root.loaded = true;
        else gone.call();
    };
    request.open("GET", Qt.resolvedUrl("data.json"));
    request.send();
}
Timer { interval: 1000; running: true; onTriggered: if (!root.loaded) root.failed() }
signal failed()`;

test("opens a signed app that works", async () => {
  expect(await check("works", START)).toEqual({
    exitCode: 0,
    stderr: expect.stringMatching(/^The signed app opens in Qt \d+\.\d+\.\d+\.$/) as string,
  });
}, 60_000);

test("opens the version of the rollout, and not the live one", async () => {
  expect((await check("rollout", START)).stderr).toStartWith("The signed app opens in Qt");

  const { exitCode, stderr } = await check("rollout", FAILS, { version: "1.0.2", share: 10 });

  expect(exitCode).toBe(1);
  expect(stderr).toStartWith("The app opens without a signature, and the signed app does not:");
}, 60_000);

test("opens the live version of an older publisher, which wrote no record of it", async () => {
  expect(await check("older", START, { hasRecord: false })).toEqual({
    exitCode: 0,
    stderr: expect.stringMatching(/^The signed app opens in Qt/) as string,
  });
}, 60_000);

test("fails when only the signed app does not open", async () => {
  const { exitCode, stderr } = await check("fails", FAILS);

  expect(exitCode).toBe(1);
  expect(stderr).toStartWith("The app opens without a signature, and the signed app does not:");
  expect(stderr).toContain("Root.qml: ReferenceError: gone is not defined");
  expect(stderr).not.toContain("data:");
}, 60_000);

test("shows the messages that only the signed app has", async () => {
  const { exitCode, stderr } = await check(
    "warns",
    `${START}\nLoader { id: part }\nBinding { target: part; property: "source"; value: "gone.qml" }\nImage { source: "data.json" }`,
  );

  expect(exitCode).toBe(0);
  expect(stderr).toMatch(/^Warning: only the signed app reports this in Qt \d+\.\d+\.\d+:\n/);
  expect(stderr).not.toMatch(/data:|%22/);
}, 60_000);

test("says when it cannot know", async () => {
  expect((await check("needs-more", `${START}\nrequired property int size`)).stderr).toMatch(
    /^The app does not open in Qt \d+\.\d+\.\d+ on this computer, also without a signature\./,
  );
}, 60_000);

test("goes on without Qt", async () => {
  expect(await check("no-qt", START, { qt: folder })).toEqual({
    exitCode: 0,
    stderr: "The signed app was not opened, because qmltestrunner of Qt is not here. Set QT_BIN to its folder.",
  });
});

test("opens nothing without a signature", async () => {
  expect(await check("unsigned", START, { privateKeys: [] })).toEqual({ exitCode: 0, stderr: "" });
});
