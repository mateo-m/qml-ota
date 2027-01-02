#!/usr/bin/env bun
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { readAddress } from "./access.js";
import { checkChannel } from "./check.js";
import { openSignedUpdate } from "./open.js";
import { publishUpdate } from "./publish.js";
import { createKeyPair, readPublicKey } from "./sign.js";

const USAGE = `Usage: quilm publish --id <id> --version <x.y.z> --entry <file.qml>
         --source <folder> --channel <folder> [--revision <hex>]
         [--key <file>] [--details] [file ...]
       quilm check --channel <folder> --address <url>
       quilm key --key <file>
       quilm mcp [--channels <file>] [--key <file>] [--read-only]
       quilm mcp --dashboard <url> [--read-only]
       quilm build --platform <android|windows|linux|macos|ios>
         [--folder <folder>] [--needs]

publish  Writes the files of <source> as a new revision in the <channel> folder,
         and then names it in current.json. Without a list, it takes all the files.
         It signs the update with the private key in the <key> file, or in the
         variable QUILM_PRIVATE_KEY. Repeat --key to sign with more keys.
         With --details, it also prints the notes for apps with "keep: true".
check    Downloads the newest update from <url>, and compares each file with
         the <channel> folder. Run it before you upload current.json.
         With Qt, it also opens a signed app once. QT_BIN is the folder of Qt.
key      Makes a private key in a new <key> file, and prints its public key for
         the launcher. For a file that exists, it only prints the public key.
mcp      Serves the channels to an AI agent, which starts this command itself.
         The <channels> file has the same list as the CHANNELS variable of the
         dashboard, and without it the command reads that variable. It signs
         each upload as publish does. With --read-only, the agent can only look.
         With --dashboard, it uses the channels of a dashboard. The agent gives
         you a link, and you can open it on any device to connect this computer.
build    Builds the app in <folder>, or in the current folder, on this computer. It
         needs a CMakeLists.txt and a quilm.json with the version of Qt. QT_ROOT_DIR
         is the folder of the Qt for the platform. It signs when the variables with
         your keys are set, and prints build.json, which describes the packages.
         With --needs, it only prints which parts of Qt you have to install.`;

// No message has the path, because a person can give the text of the key in its place.
const readKey = (path: string) => {
  try {
    const text = readFileSync(path, "utf8");

    // Windows has no such mode, and gives the file the permissions of its folder.
    if (process.platform !== "win32" && statSync(path).mode & 0o077) {
      console.error("Warning: other users of this computer can open the key file. Run chmod 600 on it.");
    }

    return text;
  } catch {
    throw new Error("Cannot read the key file. Give --key the path of a file");
  }
};

const readKeys = (paths: readonly string[]) => {
  // Without the name from before 0.3.0, a CI that still sets it would publish updates without a signature.
  const text = process.env.QUILM_PRIVATE_KEY ?? process.env.QML_OTA_PRIVATE_KEY;

  if (paths.length > 0) return paths.map(readKey);
  if (text === "") throw new Error("QUILM_PRIVATE_KEY is empty. Remove it to publish without a signature");

  return text === undefined ? [] : [text];
};

const makeKey = (path: string) => {
  if (existsSync(path)) return readPublicKey(readKey(path));

  const { publicKey, privateKey } = createKeyPair();

  try {
    writeFileSync(path, privateKey, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("Cannot write the key file. Give --key a path in a folder that exists");
  }

  return publicKey;
};

const readVersion = () =>
  (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

const readChannelList = async (path: string | undefined) => {
  const { readChannels } = await import("./config.js");

  if (path !== undefined) return readChannels(readFileSync(path, "utf8"), path);
  if (process.env.CHANNELS) return readChannels(process.env.CHANNELS, "CHANNELS");

  throw new Error("Give --channels the path of a file with your channels, or set the CHANNELS variable");
};

const readCommand = (args: readonly string[]): (() => void | Promise<void>) | null => {
  const text = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      ...{ id: text, version: text, entry: text, source: text, channel: text, revision: text },
      address: text,
      key: { type: "string", multiple: true },
      channels: text,
      dashboard: text,
      "read-only": { type: "boolean" },
      ...{ platform: text, folder: text },
      needs: { type: "boolean" },
      details: { type: "boolean" },
    },
  });
  const [command, ...files] = positionals;
  const { id, version, entry, source, channel, revision, address, key = [], channels, dashboard } = values;
  const [keyFile] = key;

  if (command === "key" && keyFile) return () => console.info(makeKey(keyFile));

  if (command === "check" && channel && address) {
    return async () => {
      const { revision, isCurrent } = await checkChannel({ channelFolder: channel, channel: address });

      console.info(
        `${revision} ${isCurrent ? "is complete and current" : "is complete, and current.json does not name it yet"}`,
      );
      for (const line of await openSignedUpdate(channel, revision)) console.error(line);
    };
  }

  if (command === "mcp" && dashboard) {
    if (channels || keyFile) throw new Error("The dashboard has the channels. Leave out --channels and --key");

    return async () => {
      const { serveRemoteAgent } = await import("./remote.js");

      serveRemoteAgent({
        version: readVersion(),
        address: readAddress(dashboard, "--dashboard"),
        isReadOnly: values["read-only"] === true,
      });
    };
  }

  if (command === "mcp") {
    return async () => {
      // The other commands do not need its packages.
      const { serveLocalAgent } = await import("./mcp.js");
      const isReadOnly = values["read-only"] === true;

      serveLocalAgent({
        version: readVersion(),
        channels: await readChannelList(channels),
        privateKeys: isReadOnly ? [] : readKeys(key),
        isReadOnly,
      });
    };
  }

  if (command === "build" && values.platform) {
    const { platform, folder = ".", needs } = values;

    return async () => {
      const { buildApp, isPlatform, listNeeds } = await import("./build.js");

      if (!isPlatform(platform)) throw new Error("--platform must be android, windows, linux, macos or ios");

      console.info(needs ? listNeeds(folder, platform) : JSON.stringify(buildApp(folder, platform), null, 2));
    };
  }

  if (command !== "publish" || !id || !version || !entry || !source || !channel) return null;

  return () => {
    const privateKeys = readKeys(key);
    const update = { id, version, entry, source, revision, channelFolder: channel, privateKeys };
    const published = publishUpdate({ ...update, files: files.length > 0 ? files : undefined });
    const isSigned = privateKeys.length > 0;
    const place = isSigned ? "Not in the signed update" : "Not in the update on the device";
    const notes = [
      ...published.leftOut.map(({ path, reason }) => `${place}: ${path} (${reason})`),
      ...published.warnings.map((warning) => `Warning: ${warning}`),
    ];

    if (published.keepProblem !== null) console.error(published.keepProblem);

    if (isSigned || values.details) for (const note of notes) console.error(note);
    else if (notes.length > 0)
      console.error(`${notes.length} notes for apps with "keep: true". Add --details to read them.`);

    console.info(published.revision);
  };
};

try {
  const args = process.argv.slice(2);

  if (args.join(" ").includes("PRIVATE KEY-----"))
    throw new Error("This command has the text of a private key. Give --key the path of its file");

  const run = readCommand(args);

  if (run === null) {
    console.error(USAGE);
    process.exitCode = 1;
  } else await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
