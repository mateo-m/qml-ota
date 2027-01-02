// Checks the packages of `quilm build`, and starts the app with a channel on this computer: bun tests/build/start.ts <platform> <folder>
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BuiltApp, PackageKind } from "../../src/build.js";
import { publishUpdate } from "../../src/index.js";

// The address of the channel is in example/main.qml.
const PORT = 8085;

const MOST_MS = 90_000;

const NAME = "Quilm test";

const [platform = "", packages = ""] = process.argv.slice(2);

const folder = mkdtempSync(join(tmpdir(), "quilm-start-"));

const app = JSON.parse(readFileSync(join(packages, "build.json"), "utf8")) as BuiltApp;

const fail = (message: string): never => {
  throw new Error(message);
};

const run = async (command: string[], cwd = process.cwd()) => {
  const child = Bun.spawn(command, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);

  if ((await child.exited) !== 0) fail(`${command.join(" ")} failed:\n${output}${errors}`);

  return output + errors;
};

const getPackage = (kind: PackageKind) =>
  join(packages, app.packages.find((found) => found.kind === kind)?.file ?? fail(`No package of the kind ${kind}`));

const checkFiles = () => {
  for (const { file, size, sha256 } of app.packages) {
    const bytes = readFileSync(join(packages, file));

    if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== sha256)
      fail(`build.json does not describe ${file}`);
  }
};

const expectText = (output: string, text: string) => {
  if (!output.includes(text)) fail(`Expected ${text} in:\n${output}`);
};

const checkAppleVersion = async (plist: string) =>
  expectText(await run(["plutil", "-extract", "CFBundleShortVersionString", "raw", plist]), app.version);

/** Each one checks the signature, and gives the command that starts the app. */
const PREPARE: Record<string, () => Promise<string[]>> = {
  android: async () => {
    const tools = join(process.env.ANDROID_HOME ?? "", "build-tools");
    const signer = join(tools, readdirSync(tools).sort().at(-1) ?? "", "apksigner");

    expectText(await run([signer, "verify", "--print-certs", getPackage("apk")]), `CN=${NAME}`);
    expectText(await run(["jarsigner", "-verify", "-verbose", "-certs", getPackage("aab")]), `CN=${NAME}`);
    await run(["adb", "install", getPackage("apk")]);
    await run(["adb", "reverse", `tcp:${PORT}`, `tcp:${PORT}`]);

    return ["adb", "shell", "monkey", "-p", "org.example.clock", "-c", "android.intent.category.LAUNCHER", "1"];
  },
  windows: async () => {
    await run(["tar", "-xf", getPackage("zip"), "-C", folder]);

    const script =
      "Get-AuthenticodeSignature clock.exe | ForEach-Object { $_.SignerCertificate.Subject; $_.TimeStamperCertificate.Subject }";

    expectText(await run(["pwsh", "-NoProfile", "-Command", script], folder), `CN=${NAME}`);

    return [join(folder, "clock.exe")];
  },
  linux: async () => ["xvfb-run", "-a", getPackage("appimage"), "--appimage-extract-and-run"],
  macos: async () => {
    const volume = join(folder, "volume");

    await run(["hdiutil", "attach", getPackage("dmg"), "-mountpoint", volume, "-nobrowse"]);
    cpSync(join(volume, "clock.app"), join(folder, "clock.app"), { recursive: true, verbatimSymlinks: true });
    await run(["hdiutil", "detach", volume]);

    await checkAppleVersion(join(folder, "clock.app/Contents/Info.plist"));

    const signature = await run(["codesign", "--display", "--verbose=4", join(folder, "clock.app")]);

    await run(["codesign", "--verify", "--deep", "--strict", join(folder, "clock.app")]);
    expectText(signature, app.packages[0]?.signed ? `Authority=${NAME}` : "Signature=adhoc");

    return [join(folder, "clock.app/Contents/MacOS/clock")];
  },
  ios: async () => {
    await run(["ditto", "-x", "-k", getPackage("simulator"), folder]);
    await checkAppleVersion(join(folder, "clock.app/Info.plist"));

    const list = JSON.parse(await run(["xcrun", "simctl", "list", "devices", "available", "--json"])) as {
      devices: Record<string, { udid: string; name: string }[]>;
    };
    const device =
      Object.values(list.devices)
        .flat()
        .find(({ name }) => name.startsWith("iPhone"))?.udid ?? fail("No iPhone simulator");

    await run(["xcrun", "simctl", "bootstatus", device, "-b"]);
    await run(["xcrun", "simctl", "install", device, join(folder, "clock.app")]);

    return ["xcrun", "simctl", "launch", "--console-pty", device, "org.example.clock"];
  },
};

checkFiles();

const command = (await PREPARE[platform]?.()) ?? fail(`Unknown platform: ${platform}`);

// macOS starts no app with the hardened runtime when its libraries have a certificate that is not from Apple.
if (platform === "macos" && app.packages[0]?.signed) {
  console.info("The signature is right");
  process.exit();
}

const channelFolder = join(folder, "site/clock");

mkdirSync(channelFolder, { recursive: true });
publishUpdate({
  id: "org.example.clock",
  version: "1.0.1",
  entry: "Root.qml",
  source: join(import.meta.dir, "update"),
  channelFolder,
});

const { promise: reported, resolve: report } = Promise.withResolvers<string>();

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  fetch: async (request) => {
    const { pathname } = new URL(request.url);

    console.info(`${request.method} ${pathname}`);

    if (request.method === "POST") {
      const { version, outcome } = (await request.json()) as { version: string; outcome: string };

      report(`${version} ${outcome}`);

      return new Response(null, { status: 204 });
    }

    const path = join(folder, "site", pathname);

    return existsSync(path) ? new Response(Bun.file(path)) : new Response("Not found", { status: 404 });
  },
});

const child = Bun.spawn(command, {
  env: { ...process.env, QT_ASSUME_STDERR_HAS_CONSOLE: "1" },
  stdio: ["ignore", "inherit", "inherit"],
});

// On Android, this is only the command that asks the emulator to start the app.
const stopped = platform === "android" ? reported : child.exited.then((code) => `it stopped with the code ${code}`);
const answer = await Promise.race([reported, stopped, Bun.sleep(MOST_MS).then(() => "no report")]);

if (platform === "android")
  console.info(await run(["adb", "logcat", "-d", "-s", "clock", "qt", "AndroidRuntime", "DEBUG"]));
child.kill();
await server.stop(true);

if (answer !== "1.0.1 opened") fail(`The app did not open the update: ${answer}`);

console.info("The app opened the update");
process.exit();
