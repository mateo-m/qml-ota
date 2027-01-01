#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { checkChannel } from "./check.js";
import { publishUpdate } from "./publish.js";
import { createKeyPair, readPublicKey } from "./sign.js";

const USAGE = `Usage: qml-ota publish --id <id> --version <x.y.z> --entry <file.qml>
         --source <folder> --channel <folder> [--revision <hex>]
         [--key <file>] [file ...]
       qml-ota check --channel <folder> --address <url>
       qml-ota key --key <file>

publish  Writes the files of <source> as a new revision in the <channel> folder,
         and then names it in current.json. Without a list, it takes all the files.
         It signs the update with the private key in the <key> file, or in the
         variable QML_OTA_PRIVATE_KEY. Repeat --key to sign with more keys.
check    Downloads the newest update from <url>, and compares each file with
         the <channel> folder. Run it before you upload current.json.
key      Makes a private key in a new <key> file, and prints its public key for
         the launcher. For a file that exists, it only prints the public key.`;

const readKeys = (paths: readonly string[]) => {
  const text = process.env.QML_OTA_PRIVATE_KEY;

  if (paths.length > 0) return paths.map((path) => readFileSync(path, "utf8"));

  return text ? [text] : [];
};

const makeKey = (path: string) => {
  if (existsSync(path)) return readPublicKey(readFileSync(path, "utf8"));

  const { publicKey, privateKey } = createKeyPair();

  writeFileSync(path, privateKey, { flag: "wx", mode: 0o600 });

  return publicKey;
};

const readCommand = (args: readonly string[]) => {
  const text = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      ...{ id: text, version: text, entry: text, source: text, channel: text, revision: text },
      address: text,
      key: { type: "string", multiple: true },
    },
  });
  const [command, ...files] = positionals;
  const { id, version, entry, source, channel, revision, address, key = [] } = values;
  const [keyFile] = key;

  if (command === "key" && keyFile) return () => console.info(makeKey(keyFile));

  if (command === "check" && channel && address) {
    return async () => {
      const { revision, isCurrent } = await checkChannel({ channelFolder: channel, channel: address });

      console.info(`${revision} ${isCurrent ? "is complete and current" : "is complete, and current.json does not name it yet"}`);
    };
  }

  if (command !== "publish" || !id || !version || !entry || !source || !channel) return null;

  return () => {
    const update = { id, version, entry, source, revision, channelFolder: channel, privateKeys: readKeys(key) };
    const published = publishUpdate({ ...update, files: files.length > 0 ? files : undefined });

    for (const { path, reason } of published.leftOut) console.error(`Not in the signed update: ${path} (${reason})`);
    console.info(published.revision);
  };
};

try {
  const run = readCommand(process.argv.slice(2));

  if (run === null) {
    console.error(USAGE);
    process.exitCode = 1;
  } else await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
