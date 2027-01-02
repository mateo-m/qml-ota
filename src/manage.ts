import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readAtMost } from "./answer.js";
import { checkChannel } from "./check.js";
import type { ChannelConfig } from "./config.js";
import { Problem } from "./problem.js";
import {
  REVISION,
  SERVABLE_NAME,
  VERSION,
  listParts,
  listRevision,
  namePartsFile,
  nameSignedFile,
  publishUpdate,
} from "./publish.js";
import { createQueue, runEach } from "./queue.js";
import { type Snapshot, type Storage, type StoredFile, createStorage } from "./storage.js";

export type Release = { readonly version: string; readonly revision: string };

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

const CURRENT = "current.json";

const ANSWER_MS = 10_000;

const CHECK_MINUTES = 2;

/** A launcher refuses a longer one. */
const MOST_CHARACTERS = 1024;

/** A character has at most 4 bytes. */
const MOST_BYTES = 4 * MOST_CHARACTERS;

const parseRelease = (bytes: Uint8Array | null, id: string): Release | null => {
  if (!bytes) return null;

  try {
    const text = new TextDecoder().decode(bytes);

    if (text.length > MOST_CHARACTERS) return null;

    const release = JSON.parse(text) as Record<string, unknown> | null;
    const { version, revision } = release ?? {};

    if (release?.id !== id || release.api !== 1) return null;
    if (typeof version !== "string" || typeof revision !== "string") return null;

    return VERSION.test(version) && REVISION.test(revision) ? { version, revision } : null;
  } catch {
    return null;
  }
};

/** The same files can come back under another version. */
const isSame = (one: Partial<Release> | null, other: Partial<Release> | null) =>
  one?.revision === other?.revision && one?.version === other?.version;

const readParts = (list: Uint8Array) => {
  try {
    return listParts(new TextDecoder().decode(list));
  } catch {
    return null;
  }
};

/** Why a host gives no answer, for a person. The code is for a search. */
const explainSilence = (error: unknown) => {
  if (!(error instanceof Error)) return "There is no connection to it.";
  if (error.name === "TimeoutError") return `It did not answer for ${ANSWER_MS / 1000} seconds.`;

  return `There is no connection to it${"code" in error ? ` (${String(error.code)})` : ""}.`;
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

  const readCurrent = async (snapshot: Snapshot) => parseRelease(await snapshot.read(CURRENT, MOST_BYTES), id);

  /** Asks the host, because a launcher gets the answer of the host and not the file in the storage. */
  const readServed = async (live: Release | null) => {
    try {
      const response = await fetch(`${address}${CURRENT}?check=${Date.now()}`, {
        signal: AbortSignal.timeout(ANSWER_MS),
      });

      if (!response.ok && response.status !== 404)
        return { status: "error", reason: `It answers with status ${response.status}.` } as const;

      const release = response.ok ? parseRelease(await readAtMost(response, MOST_BYTES), id) : null;

      if (response.ok && !release)
        return { status: "error", reason: "It sends a file that no launcher accepts." } as const;
      if (isSame(release, live)) return { status: "same" } as const;

      return { status: "behind", version: release?.version ?? null } as const;
    } catch (error) {
      return { status: "error", reason: explainSilence(error) } as const;
    }
  };

  const readVersions = async (snapshot: Snapshot) => {
    const revisions = new Set(
      snapshot.paths.map((path) => path.split("/")[0] ?? "").filter((part) => REVISION.test(part)),
    );
    // With hundreds of versions, a search in the list for each one would hold up the whole server.
    const paths = new Set(snapshot.paths);
    const isSigned = (revision: string) => paths.has(nameSignedFile(revision));
    const releases = await runEach([...revisions], async (revision) => {
      const release = parseRelease(await snapshot.read(`${revision}.json`, MOST_BYTES), id);

      // A copied record can name the files of another version, which would then be here twice.
      return release?.revision === revision ? release : null;
    });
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
  const checkHost = async (snapshot: Snapshot, revision: string, release: Uint8Array) => {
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
      for (const file of [...files, { path: CURRENT, bytes: release }]) writeFile(folder, file);

      const signal = AbortSignal.timeout(CHECK_MINUTES * 60_000);

      try {
        await checkChannel({ channelFolder: folder, channel: address, signal });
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

  return {
    /** `onLive` gets the live version before another change can come, and its result is in `seen`. */
    read: async <Seen>(onLive: (live: Release | null) => Seen) => {
      const { snapshot, live, seen } = await runAlone(async () => {
        const snapshot = await storage.open();
        const live = await readCurrent(snapshot);

        return { snapshot, live, seen: onLive(live) };
      });
      // A host that takes long must not hold up a person who turns updates off.
      const [served, versions] = await Promise.all([readServed(live), readVersions(snapshot)]);

      return { live, served, ...versions, seen };
    },

    /** The live version, and each other one whose revision is not in `known`. */
    listNew: async (known: ReadonlySet<string>) => {
      const snapshot = await storage.open();
      const paths = snapshot.paths.filter((path) => !known.has(path.split("/")[0] ?? ""));
      const live = await readCurrent(snapshot);

      return [...(live ? [live] : []), ...(await readVersions({ ...snapshot, paths })).versions];
    },

    /** The live version, or the newest one while updates are off. */
    openNewest: async () => {
      const snapshot = await storage.open();
      const release = (await readCurrent(snapshot)) ?? (await readVersions(snapshot)).versions[0];

      return { snapshot, revision: release?.revision };
    },

    makeLive: async (revision: string, { checkAccess, onDone }: Around<Release> = {}) => {
      const snapshot = await storage.open();
      // Another text could be a path out of the channel.
      const bytes = REVISION.test(revision) ? await snapshot.read(`${revision}.json`, MOST_BYTES) : null;
      const release = parseRelease(bytes, id);

      if (!bytes || release?.revision !== revision) throw new Problem(404, "This version is not on the host any more.");

      const before = await readCurrent(snapshot);

      await checkHost(snapshot, revision, bytes);
      await runAlone(async () => {
        const latest = await storage.open();

        if (!isSame(await readCurrent(latest), before)) {
          throw new Problem(
            409,
            "The live version changed during the check, so this one is not live. Look at the channel, and try again.",
          );
        }

        await checkAccess?.();
        await storage.write([{ path: CURRENT, bytes }], `Make ${release.version} live`, latest);
        onDone?.(release);
      });

      return release;
    },

    turnOff: ({
      onLive,
      checkAccess,
      onDone,
    }: Around<void> & { readonly onLive?: (live: Release | null) => void } = {}) =>
      runAlone(async () => {
        const snapshot = await storage.open();
        const live = await readCurrent(snapshot);

        onLive?.(live);
        if (!live) throw new Problem(409, "Updates are already off.");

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
