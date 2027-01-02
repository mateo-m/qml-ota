import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { explainSilence, readAtMost } from "./answer.js";
import { checkChannel } from "./check.js";
import type { ChannelConfig } from "./config.js";
import {
  CURRENT,
  type Current,
  MOST_BYTES,
  REVISION,
  type Release,
  type Rollout,
  endRollout,
  giveShare,
  isOff,
  isSame,
  isSameCurrent,
  parseCurrent,
  parseRecord,
  parseRelease,
  writeCurrent,
} from "./current.js";
import {
  DEVICES,
  DEVICES_BYTES,
  type Devices,
  type Target,
  addDevice,
  parseDevices,
  readCode,
  removeDevice,
  writeDevices,
} from "./devices.js";
import { type CheckOther, type Device, explainDevice } from "./explain.js";
import { Problem } from "./problem.js";
import { SERVABLE_NAME, listParts, listRevision, namePartsFile, nameSignedFile, publishUpdate } from "./publish.js";
import { createQueue, runEach } from "./queue.js";
import { type Snapshot, type Storage, type StoredFile, createStorage } from "./storage.js";

/** Both run while no other change can come between them and the change. */
export type Around<Result> = {
  /** A person can lose their role while a change waits or runs. It throws for them, right before the change. */
  readonly checkAccess?: () => Promise<unknown>;
  readonly onDone?: (result: Result) => void;
};

type Upload = {
  readonly version: string;
  /** The folder with the built app, or its files. */
  readonly source: string | readonly StoredFile[];
  /** The texts of the private keys that sign the version. */
  readonly privateKeys?: readonly string[];
};

const ANSWER_MS = 10_000;

const CHECK_MINUTES = 2;

const readParts = (list: Uint8Array) => {
  try {
    return listParts(new TextDecoder().decode(list));
  } catch {
    return null;
  }
};

const compareVersions = (first: string, second: string) => {
  const [a, b] = [first, second].map((version) => version.split(".").map(Number));

  return (b?.[0] ?? 0) - (a?.[0] ?? 0) || (b?.[1] ?? 0) - (a?.[1] ?? 0) || (b?.[2] ?? 0) - (a?.[2] ?? 0);
};

const withFolder = async <Result>(use: (folder: string) => Promise<Result>) => {
  const folder = mkdtempSync(join(tmpdir(), "quilm-channel-"));

  try {
    return await use(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

/** A name from a storage can hold `..`, which would put the file outside its folder. */
const isServable = (path: string) => path.split("/").every((part) => SERVABLE_NAME.test(part));

const writeFile = (folder: string, { path, bytes }: StoredFile) => {
  const target = join(folder, path);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
};

const writeSource = (folder: string, files: readonly StoredFile[]) => {
  const source = join(folder, "source");
  const wrong = files.find(({ path }) => !isServable(path));

  if (wrong) {
    throw new Problem(
      422,
      `Rename ${wrong.path}. Use only letters, digits, "-", "_" and ".", and start with a letter or a digit.`,
    );
  }

  mkdirSync(source);
  for (const file of files) writeFile(source, file);

  return source;
};

const readFiles = (snapshot: Snapshot, paths: readonly string[]) =>
  runEach(paths, async (path) => {
    const bytes = await snapshot.read(path);

    // A publisher can work in the folder at the same moment.
    if (!bytes) {
      throw new Problem(
        409,
        `${path} disappeared from the storage during the check. Nothing changed. Look at the storage before you try again.`,
      );
    }

    return { path, bytes };
  });

/** One channel in its storage. The dashboard and the tools for agents make all their changes with it. */
export const manageChannel = (
  { id, address, entry = "Root.qml", storage: place }: ChannelConfig,
  storage: Storage = createStorage(place),
) => {
  // A read between a change and its `onDone` would take the change for one from outside.
  const runAlone = createQueue();

  // A large upload can take minutes, and a person can still read the channel in this time.
  const uploadAlone = createQueue();

  // Everyone who can look at the channel can ask for an explanation, and each one can download a whole version.
  const compareAlone = createQueue();

  const comparisons = new Map<string, Promise<readonly string[]>>();

  const readCurrent = async (snapshot: Snapshot) => parseCurrent(await snapshot.read(CURRENT, MOST_BYTES), id);

  const readDevices = async (snapshot: Snapshot) => parseDevices(await snapshot.read(DEVICES, DEVICES_BYTES), id);

  const readRecord = async (snapshot: Snapshot, revision: string) => {
    // Another text could be a path out of the channel.
    const bytes = REVISION.test(revision) ? await snapshot.read(`${revision}.json`, MOST_BYTES) : null;
    const release = parseRecord(bytes, id, revision);

    if (!release) throw new Problem(404, "This version is not on the host any more.");

    return release;
  };

  const saveDevices = <Result>(
    change: (devices: Devices) => Devices,
    result: Result,
    message: string,
    { checkAccess, onDone }: Around<Result>,
  ) =>
    runAlone(async () => {
      const snapshot = await storage.open();
      const bytes = Buffer.from(writeDevices(id, change(await readDevices(snapshot))));

      await checkAccess?.();
      await storage.write([{ path: DEVICES, bytes }], message, snapshot);
      onDone?.(result);

      return result;
    });

  /** Asks the host, because a launcher gets the answer of the host and not the file in the storage. */
  const readServed = async (current: Current) => {
    try {
      const response = await fetch(`${address}${CURRENT}?check=${Date.now()}`, {
        signal: AbortSignal.timeout(ANSWER_MS),
      });

      if (!response.ok && response.status !== 404)
        return { status: "error", reason: `It answers with status ${response.status}.` } as const;

      const served = parseCurrent(response.ok ? await readAtMost(response, MOST_BYTES) : null, id);

      if (response.ok && isOff(served))
        return { status: "error", reason: "It sends a file that no launcher accepts." } as const;
      if (isSameCurrent(served, current)) return { status: "same" } as const;

      return { status: "behind", version: served.live?.version ?? null, rollout: served.rollout } as const;
    } catch (error) {
      return { status: "error", reason: explainSilence(error, ANSWER_MS) } as const;
    }
  };

  const readVersions = async (snapshot: Snapshot) => {
    const revisions = new Set(
      snapshot.paths.map((path) => path.split("/")[0] ?? "").filter((part) => REVISION.test(part)),
    );
    // With hundreds of versions, a search in the list for each one would hold up the whole server.
    const paths = new Set(snapshot.paths);
    const isSigned = (revision: string) => paths.has(nameSignedFile(revision));
    const releases = await runEach([...revisions], async (revision) =>
      parseRecord(await snapshot.read(`${revision}.json`, MOST_BYTES), id, revision),
    );
    const versions = releases
      .filter((release) => release !== null)
      .map((release) => ({ ...release, isSigned: isSigned(release.revision) }));

    return {
      versions: versions.sort((first, second) => compareVersions(first.version, second.version)),
      /** Revisions from a publisher that did not write the copies of `current.json` yet. */
      unnamed: revisions.size - versions.length,
      /** Whether some devices can have a public key, and then open only signed versions. */
      hasSigned: [...revisions].some(isSigned),
    };
  };

  /** Downloads the whole version from the host, as a launcher would. */
  const checkHost = async (snapshot: Snapshot, revision: string) => {
    const list = await snapshot.read(namePartsFile(revision));
    const isOwn = (path: string) =>
      path.startsWith(`${revision}/`) || path === nameSignedFile(revision) || path === namePartsFile(revision);
    const parts = list ? readParts(list) : [];

    if (!parts) {
      throw new Problem(
        409,
        `The storage holds a damaged file: ${namePartsFile(revision)}. Nothing changed. Publish this version again.`,
      );
    }

    const paths = [...snapshot.paths.filter(isOwn), ...parts];
    const wrong = paths.find((path) => !isServable(path));

    if (wrong !== undefined) {
      throw new Problem(409, `The storage holds a file with a wrong name: ${wrong}. Nothing changed. Delete it first.`);
    }

    if (!paths.includes(`${revision}/${entry}`)) {
      throw new Problem(
        409,
        `The storage has no ${entry} for this version, so devices could not open it. Nothing changed.`,
      );
    }

    const files = await readFiles(snapshot, paths);

    await withFolder(async (folder) => {
      for (const file of files) writeFile(folder, file);

      const signal = AbortSignal.timeout(CHECK_MINUTES * 60_000);

      try {
        await checkChannel({ channelFolder: folder, channel: address, revision, signal });
      } catch (error) {
        if (signal.aborted) {
          throw new Problem(
            409,
            `The host did not send all files of this version within ${CHECK_MINUTES} minutes. Nothing changed. Try again in a minute.`,
          );
        }

        const [, ...details] = error instanceof Error ? error.message.split("\n") : [];

        throw new Problem(
          409,
          "The host does not serve all files of this version yet. Nothing changed. Try again in a minute.",
          details,
        );
      }
    });
  };

  /** One line for each file that the host does not send as it is. Two people who ask at the same time share one download. */
  const compareHost = (snapshot: Snapshot, revision: string) => {
    const running = comparisons.get(revision);

    if (running) return running;

    const comparison = compareAlone(async () => {
      try {
        await checkHost(snapshot, revision);

        return [];
      } catch (error) {
        if (!(error instanceof Problem)) throw error;

        // The rest of the message is for a person who tried to change something.
        return error.details.length > 0 ? error.details : [error.message.replace(/ Nothing changed\..*/, "")];
      }
    }).finally(() => comparisons.delete(revision));

    comparisons.set(revision, comparison);

    return comparison;
  };

  return {
    /** `onRead` gets the state before another change can come, and its result is in `seen`. */
    read: async <Seen>(onRead: (current: Current) => Seen) => {
      const { snapshot, current, seen } = await runAlone(async () => {
        const snapshot = await storage.open();
        const current = await readCurrent(snapshot);

        return { snapshot, current, seen: onRead(current) };
      });
      // A host that takes long must not hold up a person who turns updates off.
      const [served, versions, devices] = await Promise.all([
        readServed(current),
        readVersions(snapshot),
        readDevices(snapshot),
      ]);

      return {
        ...current,
        served,
        ...versions,
        devices: Object.entries(devices).map(([code, target]) => ({ code, ...target })),
        seen,
      };
    },

    /** Says what a device opens, and why. It compares the host with the storage too. */
    explain: async (device: Device, checkOther?: CheckOther) => {
      const snapshot = await storage.open();
      const [current, devices] = await Promise.all([readCurrent(snapshot), readDevices(snapshot)]);
      const compare = (revision: string) => compareHost(snapshot, revision);

      return explainDevice({ id, address, entry }, device, { current, devices, compare, checkOther });
    },

    /** The live version, or the newest one while updates are off. */
    openNewest: async () => {
      const snapshot = await storage.open();
      const release = (await readCurrent(snapshot)).live ?? (await readVersions(snapshot)).versions[0];

      return { snapshot, revision: release?.revision };
    },

    /** Gives the version to this percentage of the devices. With 100, the rollout of this or another version ends. */
    makeLive: async (revision: string, share: number, { checkAccess, onDone }: Around<Release> = {}) => {
      const snapshot = await storage.open();
      const release = await readRecord(snapshot, revision);
      const before = await readCurrent(snapshot);
      const after = giveShare(before, release, share);

      // `quilm publish` starts a rollout without a check, so each new device waits for one. A lower share has no new devices.
      if (!isSame(before.rollout, release) || share > (before.rollout?.share ?? 0)) await checkHost(snapshot, revision);
      await runAlone(async () => {
        const latest = await storage.open();

        if (!isSameCurrent(await readCurrent(latest), before)) {
          throw new Problem(
            409,
            "The live version changed during the check, so this one is not live. Look at the channel, and try again.",
          );
        }

        await checkAccess?.();
        await storage.write(
          [{ path: CURRENT, bytes: Buffer.from(writeCurrent(id, after)) }],
          share === 100 ? `Make ${release.version} live` : `Give ${release.version} to ${share}% of the devices`,
          latest,
        );
        onDone?.(release);
      });

      return release;
    },

    /** The devices of the rollout go back to the live version, or to the installed one without a live version. */
    stopRollout: ({ checkAccess, onDone }: Around<Rollout> = {}) =>
      runAlone(async () => {
        const snapshot = await storage.open();
        const current = await readCurrent(snapshot);
        const after = endRollout(current);
        const message = `Stop the rollout of ${current.rollout?.version}`;

        await checkAccess?.();
        if (isOff(after)) await storage.remove(CURRENT, message, snapshot);
        else await storage.write([{ path: CURRENT, bytes: Buffer.from(writeCurrent(id, after)) }], message, snapshot);
        if (current.rollout) onDone?.(current.rollout);
      }),

    /** A test device opens this version, or what the other channel has, also while updates are off. */
    assignDevice: async (
      text: string,
      target: { readonly revision: string } | { readonly channel: string },
      around: Around<Target & { readonly code: string }> = {},
    ) => {
      const code = readCode(text);
      const snapshot = await storage.open();
      const next = "revision" in target ? await readRecord(snapshot, target.revision) : target;

      if ("revision" in next) await checkHost(snapshot, next.revision);

      return saveDevices(
        (devices) => addDevice(devices, code, next),
        { code, ...next },
        `Assign the test device ${code}`,
        around,
      );
    },

    removeDevice: async (text: string, around: Around<{ readonly code: string }> = {}) => {
      const code = readCode(text);

      return saveDevices((devices) => removeDevice(devices, code), { code }, `Remove the test device ${code}`, around);
    },

    turnOff: ({ onRead, checkAccess, onDone }: Around<void> & { readonly onRead?: (current: Current) => void } = {}) =>
      runAlone(async () => {
        const snapshot = await storage.open();
        const current = await readCurrent(snapshot);

        onRead?.(current);
        if (isOff(current)) throw new Problem(409, "Updates are already off.");

        await checkAccess?.();
        await storage.remove(CURRENT, "Turn updates off", snapshot);
        onDone?.();
      }),

    /** Stores a new version. Devices do not get it before someone makes it live. */
    upload: ({ version, source, privateKeys = [] }: Upload, { checkAccess, onDone }: Around<Release> = {}) =>
      withFolder(async (folder) => {
        const channelFolder = join(folder, "channel");
        const isSigned = privateKeys.length > 0;
        const appFolder = typeof source === "string" ? source : writeSource(folder, source);

        const { revision, leftOut, warnings, keepProblem } = (() => {
          try {
            return publishUpdate({ id, version, entry, source: appFolder, channelFolder, privateKeys });
          } catch (error) {
            throw new Problem(422, error instanceof Error ? error.message : String(error));
          }
        })();
        const record = `${revision}.json`;
        const signature = nameSignedFile(revision);
        const stored = [...listRevision(channelFolder, revision), record].map((path) => ({
          path,
          bytes: readFileSync(join(channelFolder, path)),
        }));

        await uploadAlone(async () => {
          const snapshot = await storage.open();
          const known = parseRelease(await snapshot.read(record, MOST_BYTES), id);
          const hasSignature = snapshot.paths.includes(signature);
          const isNewlySigned = isSigned && !hasSignature && known?.version === version;

          const list = known?.version === version ? await snapshot.read(namePartsFile(revision)) : null;
          const isDamaged = list !== null && readParts(list) === null;

          if (known && !isNewlySigned && !isDamaged) {
            throw new Problem(409, `These files are already here as version ${known.version}.`);
          }
          // The signature is for the version number that these files had, so a launcher would refuse another one.
          if (hasSignature && !isSigned) {
            throw new Problem(
              409,
              "These files are already here with a signature for their old version number. Publish them again from the computer that has the key.",
            );
          }

          await checkAccess?.();
          // The name of a part is the hash of its text, so a part that is here already is the same one.
          const added = stored.filter(({ path }) => !path.startsWith("parts/") || !snapshot.paths.includes(path));

          await storage.write(added, `Upload ${version}`, snapshot);
          onDone?.({ version, revision });
        });

        return {
          version,
          revision,
          isSigned,
          leftOut,
          warnings: keepProblem === null ? warnings : [...warnings, keepProblem],
        };
      }),
  };
};
