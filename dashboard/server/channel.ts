import { manageChannel } from "../../src/manage.js";
import type { Release } from "../../src/manage.js";
import type { Storage, StoredFile } from "../../src/storage.js";
import type { ChannelConfig } from "./config.ts";
import { countReport, type Database, getDay, listCounts, takeNews } from "./database.ts";
import { readIcon } from "./icon.ts";
import { type Actor, listActivity, logChannel, readLastLive } from "./log.ts";
import type { ChannelEvent } from "./webhooks.ts";

export type { Release };

type CheckAccess = () => Promise<unknown>;

type Outcome = "opened" | "failed";

const DAYS_SHOWN = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Everyone can send a report, and an invented version must not make the dashboard ask the storage each time. */
const LOOK_MS = 60 * 1000;

/** How many of them wait for the next look, so that they cannot fill the memory. */
const MOST_WAITING = 1000;

const EVENT_TYPES = {
  uploaded: "version.uploaded",
  live: "version.live",
  off: "updates.off",
  changed: "channel.changed",
} as const;

type Entry = Omit<Parameters<typeof logChannel>[2], "action" | "channel"> & {
  readonly action: keyof typeof EVENT_TYPES;
};

type Tell = (organization: string, event: ChannelEvent) => void;

/** A channel with what the dashboard knows about it: who changed it, and how many devices opened it. */
export const openChannel = (config: ChannelConfig, database: Database, tell: Tell, storage?: Storage) => {
  const { name, organization, id, address } = config;
  const channel = manageChannel(config, storage);

  /** The versions of the channel by their revision, as far as the dashboard saw them. */
  const versions = new Map<string, string>();
  let lastLook = Number.NEGATIVE_INFINITY;
  let nextLook: Promise<void> | null = null;
  let waiting = 0;

  const isKnown = (version: string) => [...versions.values()].includes(version);

  const addVersion = ({ version, revision }: Release) => versions.set(revision, version);

  const lookForVersions = async () => {
    await Bun.sleep(Math.max(0, lastLook + LOOK_MS - Date.now()));
    nextLook = null;
    lastLook = Date.now();
    try {
      for (const release of await channel.listNew(new Set(versions.keys()))) addVersion(release);
    } catch (error) {
      console.error(error);
    }
  };

  const hasVersion = async (version: string) => {
    if (isKnown(version)) return true;
    if (waiting >= MOST_WAITING) return false;

    waiting++;
    nextLook ??= lookForVersions();
    await nextLook;
    waiting--;

    return isKnown(version);
  };

  const log = ({ action, ...entry }: Entry) => {
    const { version = null, revision = null, person = null } = entry;

    if (version !== null && revision !== null) addVersion({ version, revision });

    // A server that stops between the two would lose the message.
    database.transaction(() => {
      logChannel(database, organization, { channel: name, action, ...entry });
      tell(organization, { type: EVENT_TYPES[action], channel: name, version, revision, person });
    });
  };

  const logOutsideChange = (live: Release | null) => {
    const known = readLastLive(database, name);
    const release = { version: live?.version ?? null, revision: live?.revision ?? null };

    if ((known?.revision ?? null) !== release.revision || (known?.version ?? null) !== release.version) {
      log({ action: "changed", ...release });
    }
  };

  return {
    name,
    organization,
    id,

    /** Only a version that the channel has is news, and only its first failure on a day. */
    report: async (version: string, outcome: Outcome) => {
      const report = { channel: name, version, outcome };
      const isCounted = countReport(database, report, isKnown(version));

      if (isCounted && outcome === "opened") return;
      if (!(await hasVersion(version))) return;
      if (!isCounted) countReport(database, report, true);
      if (outcome === "opened") return;
      database.transaction(() => {
        if (takeNews(database, report)) tell(organization, { type: "version.failed", channel: name, version });
      });
    },

    read: async () => {
      const { seen: activity, ...details } = await channel.read((live) => {
        logOutsideChange(live);

        return listActivity(database, organization, name);
      });

      return {
        name,
        id,
        address,
        ...details,
        days: Array.from({ length: DAYS_SHOWN }, (_, index) =>
          getDay(new Date(Date.now() - (DAYS_SHOWN - 1 - index) * DAY_MS)),
        ),
        counts: listCounts(database, name, getDay(new Date(Date.now() - (DAYS_SHOWN - 1) * DAY_MS))),
        activity,
      };
    },

    readIcon: async () => {
      const { snapshot, revision } = await channel.openNewest();

      return readIcon(snapshot, revision);
    },

    makeLive: (revision: string, actor: Actor, checkAccess: CheckAccess) =>
      channel.makeLive(revision, {
        checkAccess,
        onDone: (release) => log({ action: "live", ...actor, ...release }),
      }),

    turnOff: (actor: Actor, checkAccess: CheckAccess) =>
      channel.turnOff({
        onLive: logOutsideChange,
        checkAccess,
        onDone: () => log({ action: "off", ...actor, version: null, revision: null }),
      }),

    /** The private key stays where the app is built, so a version from here never has a signature. */
    upload: async (version: string, files: readonly StoredFile[], actor: Actor, checkAccess: CheckAccess) => {
      const { revision, isSigned } = await channel.upload(
        { version, source: files },
        { checkAccess, onDone: (release) => log({ action: "uploaded", ...actor, ...release }) },
      );

      return { version, revision, isSigned };
    },
  };
};

export type Channel = ReturnType<typeof openChannel>;

export type ChannelDetails = Awaited<ReturnType<Channel["read"]>>;
