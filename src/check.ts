import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readAtMost } from "./answer.js";
import { isChannel } from "./channel.js";
import { CURRENT, REVISION } from "./current.js";
import { listRevision } from "./publish.js";
import { runEach } from "./queue.js";

export type Channel = {
  /** The local folder that `publishUpdate()` wrote. */
  readonly channelFolder: string;
  /** The `channel` address of the launcher. */
  readonly channel: string;
  /** Without it, the newest version in `current.json`, also when only a part of the devices gets it. */
  readonly revision?: string | undefined;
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

/** What the host serves in another way than these files. */
export const findProblems = async (
  channel: string,
  files: readonly { readonly path: string; readonly read: () => Uint8Array }[],
  signal?: AbortSignal,
) => {
  const answers = await runEach(files, async ({ path, read }) => {
    const problem = await findProblem(channel + path, read(), signal ?? null);

    return problem && `${path}: ${problem}`;
  });

  return answers.filter((answer) => answer !== null).sort();
};

export type CheckedUpdate = {
  readonly revision: string;
  /** Whether launchers already get this revision, because the host serves the same `current.json`. */
  readonly isCurrent: boolean;
};

/** Compares each file of an update with the answer of the host. It throws with the list of the files that differ. */
export const checkChannel = async ({ channelFolder, channel, revision, signal }: Channel): Promise<CheckedUpdate> => {
  if (!isChannel(channel)) throw new Error(`Invalid channel: ${JSON.stringify(channel)}`);

  const path = join(channelFolder, CURRENT);
  const current = existsSync(path) ? readFileSync(path) : null;
  const { revision: live, rollout } = JSON.parse(current?.toString() ?? "{}") as {
    revision?: string;
    rollout?: { revision: string };
  };
  const checked = revision ?? rollout?.revision ?? live;

  if (!checked) throw new Error(`There is no ${CURRENT} in ${channelFolder}`);
  // Another text could be a path to the version of another channel.
  if (!REVISION.test(checked) || !existsSync(join(channelFolder, checked)))
    throw new Error(`There is no version ${checked} in ${channelFolder}`);

  const files = listRevision(channelFolder, checked).map((path) => ({
    path,
    read: () => readFileSync(join(channelFolder, path)),
  }));
  const problems = await findProblems(channel, files, signal);

  if (problems.length > 0) throw new Error(`The host does not serve the published files:\n${problems.join("\n")}`);

  const isNamed = current !== null && (checked === live || checked === rollout?.revision);
  const isCurrent =
    isNamed && (await findProblem(`${channel}${CURRENT}?check=${Date.now()}`, current, signal ?? null)) === null;

  signal?.throwIfAborted();

  return { revision: checked, isCurrent };
};
