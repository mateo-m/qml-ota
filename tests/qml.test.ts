import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createChannels } from "./channels.js";

const TESTS = [
  "tst_release",
  "tst_check",
  "tst_loader",
  "tst_signed",
  "tst_kept",
  "tst_reports",
  "tst_plain",
  "tst_old_launchers",
];

// A suite needs about 80 MB. An app that keeps the large answer to a report needs more than 340 MB.
const MOST_MEMORY_KB = 250_000;

// QT_PYTHON is a Python with the PyQt5 or the PySide6 wheel, for a computer without the Qt tools. QT_BIN is the folder of those tools.
const python = process.env.QT_PYTHON;

const runner = python
  ? [python, join(import.meta.dir, "qmltestrunner.py")]
  : [join(process.env.QT_BIN ?? "/usr/lib/qt5/bin", "qmltestrunner")];

const folder = mkdtempSync(join(tmpdir(), "quilm-"));

let pid = 0;

let memory: number | undefined;

const server = createChannels(folder, () => {
  // Only Linux has this file. The `resourceUsage` of Bun can also give the memory of this process, which started the other one.
  if (process.platform === "linux")
    memory = Number(/VmHWM:\s*(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]);
});

afterAll(async () => {
  await server.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

test.each(TESTS)(
  "%s",
  async (name) => {
    // No suite may read what another one saved. The apps save their settings in the current folder, and Qt on Linux has its databases in XDG_DATA_HOME.
    const cwd = join(folder, "run", name);

    mkdirSync(cwd, { recursive: true });

    const run = Bun.spawn(
      [
        ...runner,
        ...["-import", join(import.meta.dir, "stand-ins")],
        ...["-input", join(folder, "tests", `${name}.qml`)],
      ],
      {
        cwd,
        env: { ...process.env, QT_QPA_PLATFORM: "offscreen", QT_QUICK_BACKEND: "software", XDG_DATA_HOME: cwd },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    if (name === "tst_reports") pid = run.pid;

    const [output, errors, code] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    const passed = /(\d+) passed/.exec(output)?.[1];

    if (code !== 0 || process.env.QML_OUTPUT) console.error(output, errors);
    expect(code).toBe(0);
    // qmltestrunner adds two passed tests of its own, and a file that it cannot open must not pass.
    expect(Number(passed)).toBeGreaterThan(2);
    if (name === "tst_reports" && process.platform === "linux") expect(memory).toBeLessThan(MOST_MEMORY_KB);
  },
  120_000,
);
