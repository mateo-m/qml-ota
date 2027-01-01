import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkChannel } from "../../src/check.js";
import { REVISION, SERVABLE_NAME, VERSION, listFiles, nameSignedFile, publishUpdate } from "../../src/publish.js";
import type { ChannelConfig } from "./config.ts";
import { type Database, getDay, listCounts } from "./database.ts";
import { readIcon } from "./icon.ts";
import { type Actor, listActivity, logChannel, readLastLive } from "./log.ts";
import { Problem } from "./problem.ts";
import { createQueue } from "./queue.ts";
import { type Snapshot, type Storage, type StoredFile, createStorage } from "./storage.ts";

export type Release = { readonly version: string; readonly revision: string };

/** A person can lose their role while a change waits or runs. It throws for them, right before the change. */
type CheckAccess = () => Promise<unknown>;

const CURRENT = "current.json";

const ANSWER_MS = 10_000;

const CHECK_MINUTES = 2;

const READS = 8;

const DAYS_SHOWN = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

const parseRelease = (bytes: Uint8Array | null, id: string): Release | null => {
  if (!bytes) return null;

  try {
    const release = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> | null;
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

/** Why a host gives no answer, for a person. The code is for a search. */
const explainSilence = (error: unknown) => {
  if (!(error instanceof Error)) return "The dashboard cannot connect to it.";
  if (error.name === "TimeoutError") return `It did not answer for ${ANSWER_MS / 1000} seconds.`;

  return `The dashboard cannot connect to it${"code" in error ? ` (${String(error.code)})` : ""}.`;
};

const compareVersions = (first: string, second: string) => {
  const [a, b] = [first, second].map((version) => version.split(".").map(Number));

  return (b?.[0] ?? 0) - (a?.[0] ?? 0) || (b?.[1] ?? 0) - (a?.[1] ?? 0) || (b?.[2] ?? 0) - (a?.[2] ?? 0);
};

const withFolder = async <Result>(use: (folder: string) => Promise<Result>) => {
  const folder = mkdtempSync(join(tmpdir(), "qml-ota-dashboard-"));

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

export const openChannel = (
  config: ChannelConfig,
  database: Database,
  storage: Storage = createStorage(config.storage),
) => {
  const { name, organization, id, address, entry = "Root.qml" } = config;

  // A read between a change and its line in the activity would take the change for one from outside.
  const runAlone = createQueue();

  // A large upload can take minutes, and the page can still read the channel in this time.
  const uploadAlone = createQueue();

  const readCurrent = async (snapshot: Snapshot) => parseRelease(await snapshot.read(CURRENT), id);

  const log = (entry: Omit<Parameters<typeof logChannel>[2], "channel">) =>
    logChannel(database, organization, { channel: name, ...entry });

  const readLive = async (snapshot: Snapshot) => {
    const live = await readCurrent(snapshot);
    const known = readLastLive(database, name);
    const release = { version: live?.version ?? null, revision: live?.revision ?? null };

    if ((known?.revision ?? null) !== release.revision || (known?.version ?? null) !== release.version) {
      log({ action: "changed", ...release });
    }

    return live;
  };

  /** Asks the host, because a launcher gets the answer of the host and not the file in the storage. */
  const readServed = async (live: Release | null) => {
    try {
      const response = await fetch(`${address}${CURRENT}?check=${Date.now()}`, {
        signal: AbortSignal.timeout(ANSWER_MS),
      });

      if (!response.ok && response.status !== 404)
        return { status: "error", reason: `It answers with status ${response.status}.` } as const;

      const release = response.ok ? parseRelease(await response.bytes(), id) : null;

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
    const releases = await Promise.all(
      [...revisions].map(async (revision) => parseRelease(await snapshot.read(`${revision}.json`), id)),
    );
    const versions = releases
      .filter((release) => release !== null)
      .map((release) => ({ ...release, isSigned: snapshot.paths.includes(nameSignedFile(release.revision)) }));

    return {
      versions: versions.sort((first, second) => compareVersions(first.version, second.version)),
      /** Revisions from a publisher that did not write the copies of `current.json` yet. */
      unnamed: revisions.size - versions.length,
    };
  };

  const readFiles = async (snapshot: Snapshot, paths: readonly string[]) => {
    const files: StoredFile[] = [];
    const left = [...paths];

    const readNext = async () => {
      for (let path = left.pop(); path; path = left.pop()) {
        const bytes = await snapshot.read(path);

        // A publisher can work in the folder at the same moment.
        if (!bytes) {
          throw new Problem(
            409,
            `${path} disappeared from the storage during the check. Nothing changed. Look at the storage before you try again.`,
          );
        }

        files.push({ path, bytes });
      }
    };

    await Promise.all(Array.from({ length: READS }, readNext));

    return files;
  };

  /** Downloads the whole version from the host, as a launcher would. */
  const checkHost = async (snapshot: Snapshot, revision: string, release: Uint8Array) => {
    const paths = snapshot.paths.filter((path) => path.startsWith(`${revision}/`) || path === nameSignedFile(revision));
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
    name,
    organization,
    id,

    read: async () => {
      const { snapshot, live, activity } = await runAlone(async () => {
        const snapshot = await storage.open();
        const live = await readLive(snapshot);

        return { snapshot, live, activity: listActivity(database, organization, name) };
      });
      // A host that takes long must not hold up a person who turns updates off.
      const [served, versions] = await Promise.all([readServed(live), readVersions(snapshot)]);

      return {
        name,
        id,
        address,
        live,
        served,
        ...versions,
        days: Array.from({ length: DAYS_SHOWN }, (_, index) =>
          getDay(new Date(Date.now() - (DAYS_SHOWN - 1 - index) * DAY_MS)),
        ),
        counts: listCounts(database, name, getDay(new Date(Date.now() - (DAYS_SHOWN - 1) * DAY_MS))),
        activity,
      };
    },

    readIcon: async () => {
      const snapshot = await storage.open();
      const release = (await readCurrent(snapshot)) ?? (await readVersions(snapshot)).versions[0];

      return readIcon(snapshot, release?.revision);
    },

    makeLive: async (revision: string, actor: Actor, checkAccess: CheckAccess) => {
      const snapshot = await storage.open();
      const bytes = await snapshot.read(`${revision}.json`);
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

        await checkAccess();
        await storage.write([{ path: CURRENT, bytes }], `Make ${release.version} live`, latest);
        log({ action: "live", ...actor, ...release });
      });

      return release;
    },

    turnOff: (actor: Actor, checkAccess: CheckAccess) =>
      runAlone(async () => {
        const snapshot = await storage.open();
        const live = await readLive(snapshot);

        if (!live) throw new Problem(409, "Updates are already off.");

        await checkAccess();
        await storage.remove(CURRENT, "Turn updates off", snapshot);
        log({ action: "off", ...actor, version: null, revision: null });
      }),

    upload: async (version: string, files: readonly StoredFile[], actor: Actor, checkAccess: CheckAccess) => {
      const wrong = files.find(({ path }) => !isServable(path));

      if (wrong) {
        throw new Problem(
          422,
          `Rename ${wrong.path}. Use only letters, digits, "-", "_" and ".", and start with a letter or a digit.`,
        );
      }

      return withFolder(async (folder) => {
        const source = join(folder, "source");
        const channelFolder = join(folder, "channel");

        mkdirSync(source);
        for (const file of files) writeFile(source, file);

        const { revision } = (() => {
          try {
            return publishUpdate({ id, version, entry, source, channelFolder });
          } catch (error) {
            throw new Problem(422, error instanceof Error ? error.message : String(error));
          }
        })();
        const record = `${revision}.json`;
        const paths = listFiles(join(channelFolder, revision)).map((path) => `${revision}/${path}`);
        const stored = [...paths, record].map((path) => ({ path, bytes: readFileSync(join(channelFolder, path)) }));

        await uploadAlone(async () => {
          const snapshot = await storage.open();
          const known = parseRelease(await snapshot.read(record), id);

          if (known) throw new Problem(409, `These files are already here as version ${known.version}.`);
          // The signature is for the version number that these files had, so a launcher would refuse another one.
          if (snapshot.paths.includes(nameSignedFile(revision))) {
            throw new Problem(
              409,
              "These files are already here with a signature for their old version number. Publish them again from the computer that has the key.",
            );
          }

          await checkAccess();
          await storage.write(stored, `Upload ${version}`, snapshot);
          log({ action: "uploaded", ...actor, version, revision });
        });

        // The private key stays where the app is built, so a version from here never has a signature.
        return { version, revision, isSigned: false };
      });
    },
  };
};

export type Channel = ReturnType<typeof openChannel>;

export type ChannelDetails = Awaited<ReturnType<Channel["read"]>>;
