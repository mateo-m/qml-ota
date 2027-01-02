#!/usr/bin/env bun
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, parse } from "node:path";
import { parseArgs } from "node:util";

import { readAddress } from "./access.js";
import { checkChannel } from "./check.js";
import { CURRENT, describe } from "./current.js";
import { openLocalChannel } from "./local.js";
import { openSignedUpdate } from "./open.js";
import { publishUpdate } from "./publish.js";
import { createKeyPair, readPublicKey } from "./sign.js";
import { KEYS_PAGE } from "./trust.js";

const USAGE = `Usage: quilm publish --id <id> --version <x.y.z> --entry <file.qml>
         --source <folder> --channel <folder> [--revision <hex>]
         [--key <file>] [--launcher <file.qml>] [--details]
         [--share <percent>] [file ...]
       quilm check --channel <folder> --address <url> [--revision <hex>]
       quilm rollout --channel <folder> [--share <percent>]
       quilm device --channel <folder>
       quilm device --channel <folder> <code> --revision <hex>
       quilm device --channel <folder> <code> --address <url>
       quilm device --channel <folder> <code> --remove
       quilm key --key <file> [--key <file>]
       quilm mcp [--channels <file>] [--key <file>] [--read-only]
       quilm mcp --dashboard <url> [--read-only]

publish  Writes the files of <source> as a new revision in the <channel> folder,
         and then names it in current.json. Without a list, it takes all the files.
         It signs the update with the private key in the <key> file, or in the
         variable QUILM_PRIVATE_KEY. Repeat --key to sign with more keys.
         It stops when the launcher would refuse the update. For that, it reads
         "publicKeys" in the files of the update, or in the --launcher file.
         With --details, it also prints the notes for apps with "keep: true".
         With --share 10, only 10% of the devices get it, and the others keep
         the version that they have now. With --share 0, no device gets it, and
         you can then give it to test devices.
check    Downloads the newest update from <url>, and compares each file with
         the <channel> folder. Run it before you upload current.json.
         With Qt, it also opens a signed app once. QT_BIN is the folder of Qt.
         With --revision, it checks that version instead.
rollout  Changes the percentage of the devices that get the newest version.
         --share 100 gives it to all devices. --share 0 stops it, and the
         devices that have it go back. Without --share, it only shows the
         rollout. Then upload current.json.
device   Gives a version to one test device. The app shows the <code>.
         With --address, the device opens what that other channel of the same
         app has. With --remove, it gets the same as all other devices again.
         Without a <code>, it lists the test devices. Then upload devices.json.
key      Makes two private keys: one in the new <key> file to sign each update,
         and a backup key in a second file, such as ota-backup.pem for ota.pem.
         It prints the lines with both public keys for the launcher.
         For a file that exists, it only prints the public key. To add a backup
         key to that one, give both files: --key ota.pem --key ota-backup.pem.
mcp      Serves the channels to an AI agent, which starts this command itself.
         The <channels> file has the same list as the CHANNELS variable of the
         dashboard, and without it the command reads that variable. It signs
         each upload as publish does. With --read-only, the agent can only look.
         With --dashboard, it uses the channels of a dashboard. The agent gives
         you a link, and you can open it on any device to connect this computer.`;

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
  const { publicKey, privateKey } = createKeyPair();

  try {
    writeFileSync(path, privateKey, { flag: "wx", mode: 0o600 });
  } catch {
    throw new Error("Cannot write the key file. Give --key a path in a folder that exists and that you can write to");
  }

  return publicKey;
};

/** Makes the key files that are not there. It gives the public keys of all of them in the same order. */
const makeKeys = (paths: readonly string[]) => {
  const made: string[] = [];

  try {
    const publicKeys = paths.map((path) => {
      if (existsSync(path)) return readPublicKey(readKey(path));

      const publicKey = makeKey(path);

      made.push(path);

      return publicKey;
    });

    if (new Set(publicKeys).size < paths.length)
      throw new Error("Two of the --key files have the same key. A backup key must be a different key");

    return { publicKeys, made };
  } catch (error) {
    for (const path of made) rmSync(path);
    throw error;
  }
};

const showKeys = ([main = "", ...others]: readonly string[]) => {
  const isAlone = others.length === 0;

  if (isAlone && existsSync(main)) return console.info(readPublicKey(readKey(main)));

  const { dir, name, ext } = parse(main);
  const backups = isAlone ? [join(dir, `${name}-backup${ext}`)] : others;
  const found = backups.find((path) => existsSync(path));

  // Installed apps do not trust a new main key.
  if (!existsSync(main) && found !== undefined)
    throw new Error(
      `${found} is here, but the file of the main key, the first --key, is not. If you lost the main key, use the backup key in its place: ${KEYS_PAGE}#when-you-lose-the-main-key`,
    );

  const paths = [main, ...backups];
  const { publicKeys, made } = makeKeys(paths);

  for (const path of made) console.error(`Made ${path}. Keep it secret, and out of the repository.`);

  console.error(
    `Sign each update with ${main}. Move ${backups.join(" and ")} to a safe place that is not on this computer.`,
  );
  console.error("Give these public keys to the launcher, before people install the package:\n");

  const lines = publicKeys.map(
    (key, index) => `    "${key}"${index < paths.length - 1 ? "," : ""} // ${basename(paths[index] ?? "")}`,
  );

  console.info(["publicKeys: [", ...lines, "]"].join("\n"));
};

const readShare = (text: string | undefined, command: string) => {
  if (text === undefined) return undefined;
  if (!/^(\d{1,2}|100)$/.test(text)) throw new Error(`Give --share of quilm ${command} a whole number from 0 to 100`);

  return Number(text);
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
      launcher: text,
      details: { type: "boolean" },
      share: text,
      remove: { type: "boolean" },
    },
  });
  const [command, ...files] = positionals;
  const { id, version, entry, source, channel, revision, address, key = [], channels, dashboard } = values;
  const [keyFile] = key;

  if (command === "key" && keyFile && files.length === 0) return () => showKeys(key);

  if (command === "check" && channel && address) {
    return async () => {
      const checked = await checkChannel({ channelFolder: channel, channel: address, revision });

      console.info(
        `${checked.revision} ${checked.isCurrent ? "is complete and current" : "is complete, and current.json does not name it yet"}`,
      );
      for (const line of await openSignedUpdate(channel, checked.revision)) console.error(line);
    };
  }

  if (command === "rollout" && channel) {
    return () => {
      const local = openLocalChannel(channel);
      const share = readShare(values.share, command);

      if (share !== undefined) local.changeShare(share);
      console.info(describe(local.readCurrent()));
      if (share === 0 && !existsSync(join(channel, CURRENT))) console.info("Delete current.json on the host too.");
    };
  }

  if (command === "device" && channel) {
    const [code] = files;
    const targets = [revision && { revision }, address && { channel: address }].filter((target) => !!target);
    const [target] = targets;
    const changes = targets.length + (values.remove ? 1 : 0);

    if (changes !== (code ? 1 : 0) || files.length > 1) return null;

    return () => {
      const local = openLocalChannel(channel);

      if (code && target) local.assign(code, target);
      else if (code) local.remove(code);

      const devices = Object.entries(local.readDevices());

      for (const [code, target] of devices)
        console.info(`${code} ${"channel" in target ? target.channel : `${target.version} ${target.revision}`}`);
      if (devices.length === 0) console.info("There are no test devices.");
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

  if (command !== "publish" || !id || !version || !entry || !source || !channel) return null;

  return () => {
    const share = readShare(values.share, command);
    const privateKeys = readKeys(key);
    const update = { id, version, entry, source, revision, channelFolder: channel, privateKeys, share };
    const { launcher } = values;
    const published = publishUpdate({ ...update, launcher, files: files.length > 0 ? files : undefined });
    const isSigned = privateKeys.length > 0;
    const place = isSigned ? "Not in the signed update" : "Not in the update on the device";
    const notes = [
      ...published.leftOut.map(({ path, reason }) => `${place}: ${path} (${reason})`),
      ...published.warnings.map((warning) => `Warning: ${warning}`),
    ];

    for (const warning of published.keyWarnings) console.error(`Warning: ${warning}`);
    if (published.keepProblem !== null) console.error(published.keepProblem);

    if (isSigned || values.details) for (const note of notes) console.error(note);
    else if (notes.length > 0)
      console.error(`${notes.length} notes for apps with "keep: true". Add --details to read them.`);

    if (share && share < 100 && !published.live) {
      console.error(
        `Warning: ${channel} has no live version, so the other devices open the installed version. Get current.json of the host first if they have an update now.`,
      );
    }

    console.info(published.revision);
  };
};

try {
  const args = process.argv.slice(2);

  // Each Ed25519 key starts with the same letters after the first line of its file.
  if (/PRIVATE KEY-----|MC4CAQAwBQYDK2Vw/.test(args.join(" ")))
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
