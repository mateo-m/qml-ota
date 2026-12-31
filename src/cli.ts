#!/usr/bin/env bun
import { parseArgs } from "node:util";

import { checkChannel } from "./check.js";
import { publishUpdate } from "./publish.js";

const USAGE = `Usage: qml-ota publish --id <id> --version <x.y.z> --entry <file.qml>
         --source <folder> --channel <folder> [--revision <hex>] [file ...]
       qml-ota check --channel <folder> --address <url>

publish  Writes the files of <source> as a new revision in the <channel> folder,
         and then names it in current.json. Without a list, it takes all the files.
check    Downloads the newest update from <url>, and compares each file with
         the <channel> folder. Run it before you upload current.json.`;

const readCommand = (args: readonly string[]) => {
  const text = { type: "string" } as const;
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      ...{ id: text, version: text, entry: text, source: text, channel: text, revision: text },
      address: text,
    },
  });
  const [command, ...files] = positionals;
  const { id, version, entry, source, channel, revision, address } = values;

  if (command === "check" && channel && address) {
    return async () => {
      const { revision, isCurrent } = await checkChannel({ channelFolder: channel, channel: address });

      console.info(`${revision} ${isCurrent ? "is complete and current" : "is complete, and current.json does not name it yet"}`);
    };
  }

  if (command !== "publish" || !id || !version || !entry || !source || !channel) return null;

  return () => {
    const update = { id, version, entry, source, revision, channelFolder: channel };

    console.info(publishUpdate({ ...update, files: files.length > 0 ? files : undefined }).revision);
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
