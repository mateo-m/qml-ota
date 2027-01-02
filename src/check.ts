import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readAtMost } from "./answer.js";
import { isChannel } from "./channel.js";
import { CURRENT, REVISION } from "./current.js";
import { DEVICES } from "./devices.js";
import { listFiles, listRevision } from "./publish.js";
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

type Files = {
  /** The address in front of each path. */
  readonly address: string;
  readonly paths: readonly string[];
  readonly read: (path: string) => Uint8Array;
  /** Ends the downloads early, as differences. */
  readonly signal?: AbortSignal | undefined;
};

/** Compares the answer of the host with each file. It gives one line for each file that differs. */
export const findDifferences = async ({ address, paths, read, signal }: Files) => {
  const answers = await runEach(paths, async (path) => {
    const problem = await findProblem(address + path, read(path), signal ?? null);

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

  const problems = await findDifferences({
    address: channel,
    paths: listRevision(channelFolder, checked),
    read: (path) => readFileSync(join(channelFolder, path)),
    signal,
  });

  if (problems.length > 0) throw new Error(`The host does not serve the published files:\n${problems.join("\n")}`);

  const isNamed = current !== null && (checked === live || checked === rollout?.revision);
  const isCurrent =
    isNamed && (await findProblem(`${channel}${CURRENT}?check=${Date.now()}`, current, signal ?? null)) === null;

  signal?.throwIfAborted();

  return { revision: checked, isCurrent };
};

/** Compares all files of the channel with the answer of the host, before or after a move. It gives the number of files. */
export const checkWholeChannel = async ({ channelFolder, channel }: Omit<Channel, "revision" | "signal">) => {
  if (!isChannel(channel)) throw new Error(`Invalid channel: ${JSON.stringify(channel)}`);

  const paths = listFiles(channelFolder);

  if (!paths.some((path) => REVISION.test(path.split("/")[0] ?? "")))
    throw new Error(`There is no version in ${channelFolder}`);

  // Only these two change, and a host can keep an old answer for the address without a query.
  const query = `?check=${Date.now()}`;
  const changing = [CURRENT, DEVICES];
  const gone = changing.filter((path) => !paths.includes(path));
  const problems = await findDifferences({
    address: channel,
    paths: paths.map((path) => (changing.includes(path) ? path + query : path)),
    read: (path) => readFileSync(join(channelFolder, path.replace(query, ""))),
  });

  // Without one of these files, launchers wait for the status 404 or 410. Each other answer keeps an old version or gives a wrong one.
  for (const path of gone) {
    const answer = await fetch(channel + path + query).then(({ status }) => `status ${status}`, String);

    if (answer !== "status 404" && answer !== "status 410")
      problems.push(`${path}: ${answer} in place of 404, because ${channelFolder} has no such file`);
  }

  if (problems.length > 0)
    throw new Error(`The host does not serve the same channel:\n${problems.join("\n").replaceAll(query, "")}`);

  return paths.length;
};
