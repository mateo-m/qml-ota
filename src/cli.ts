#!/usr/bin/env bun
import { parseArgs } from "node:util";

import { publishUpdate } from "./publish.js";

const USAGE = `Usage: freebox-ota publish --id <id> --version <x.y.z> --entry <file.qml>
         --source <folder> --channel <folder> [--revision <hex>] [file ...]

Writes the files of <source> as a new revision in the <channel> folder, and
then names it in current.json. Without a list, it takes all the files.`;

const readUpdate = (args: readonly string[]) => {
  const text = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { id: text, version: text, entry: text, source: text, channel: text, revision: text },
  });
  const [command, ...files] = positionals;
  const { id, version, entry, source, channel, revision } = values;

  if (command !== "publish" || !id || !version || !entry || !source || !channel) return null;

  return {
    ...{ id, version, entry, source, revision, channelFolder: channel },
    files: files.length > 0 ? files : undefined,
  };
};

try {
  const update = readUpdate(process.argv.slice(2));

  if (update === null) {
    console.error(USAGE);
    process.exitCode = 1;
  } else console.info(publishUpdate(update).revision);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
