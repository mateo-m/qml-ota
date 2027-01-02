import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readAtMost } from "./answer.js";
import { isChannel } from "./channel.js";
import { listFiles, nameSignedFile } from "./publish.js";
import { runEach } from "./queue.js";

export type Channel = {
  /** The local folder that `publishUpdate()` wrote. */
  readonly channelFolder: string;
  /** The `channel` address of the launcher. */
  readonly channel: string;
  /** Ends the downloads early. The check then throws. */
  readonly signal?: AbortSignal;
};

const findProblem = async (address: string, expected: Uint8Array, signal: AbortSignal | null) => {
  try {
    const response = await fetch(address, { signal });

    if (response.status !== 200) return `status ${response.status}`;

    const served = await readAtMost(response, expected.length);

    if (!served) return `more than the ${expected.length} published bytes`;

    return served.equals(expected)
      ? null
      : `${served.length} bytes that differ from the ${expected.length} published bytes`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

export type CheckedUpdate = {
  readonly revision: string;
  /** Whether launchers already get this revision, because the host serves the same `current.json`. */
  readonly isCurrent: boolean;
};

/** Compares each file of the newest update with the answer of the host. It throws with the list of the files that differ. */
export const checkChannel = async ({ channelFolder, channel, signal }: Channel): Promise<CheckedUpdate> => {
  if (!isChannel(channel)) throw new Error(`Invalid channel: ${JSON.stringify(channel)}`);

  const current = readFileSync(join(channelFolder, "current.json"));
  const { revision } = JSON.parse(current.toString()) as { revision: string };
  const paths = listFiles(join(channelFolder, revision)).map((path) => `${revision}/${path}`);
  const compare = (path: string, expected: Uint8Array) => findProblem(channel + path, expected, signal ?? null);

  if (existsSync(join(channelFolder, nameSignedFile(revision)))) paths.push(nameSignedFile(revision));

  const answers = await runEach(paths, async (path) => {
    const problem = await compare(path, readFileSync(join(channelFolder, path)));

    return problem && `${path}: ${problem}`;
  });
  const problems = answers.filter((answer) => answer !== null);

  if (problems.length > 0)
    throw new Error(`The host does not serve the published files:\n${problems.sort().join("\n")}`);

  const problem = await compare(`current.json?check=${Date.now()}`, current);

  signal?.throwIfAborted();

  return { revision, isCurrent: problem === null };
};
