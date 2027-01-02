import { Problem } from "./problem.js";

export const API = 1;

export const CURRENT = "current.json";

export const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const REVISION = /^[a-f0-9]{16,64}$/;

/** A launcher refuses a longer `current.json`. */
const MOST_CHARACTERS = 1024;

/** A character has at most 4 bytes. */
export const MOST_BYTES = 4 * MOST_CHARACTERS;

/** The release that `current.json` names while the channel has a rollout and no live version. It is never newer than an installed app, and launchers from before the rollouts need a release there. */
const NOTHING = { version: "0.0.0", revision: "0000000000000000" };

export const isNothing = ({ revision }: Release) => revision === NOTHING.revision;

export type Release = { readonly version: string; readonly revision: string };

/** A version for a part of the devices. The share is a whole percentage from 1 to 99. */
export type Rollout = Release & { readonly share: number };

/** What `current.json` says. Without a live version and a rollout, there is no such file, and updates are off. */
export type Current = {
  /** The version for all devices that are not in the rollout. */
  readonly live: Release | null;
  readonly rollout: Rollout | null;
};

export const parseFile = (bytes: Uint8Array | null, id: string, most: number): Record<string, unknown> | null => {
  if (!bytes) return null;

  try {
    const text = new TextDecoder().decode(bytes);
    const file = text.length > most ? null : (JSON.parse(text) as Record<string, unknown> | null);

    return file?.id === id && file.api === API ? file : null;
  } catch {
    return null;
  }
};

export const readRelease = (value: unknown): Release | null => {
  const { version, revision } = (value ?? {}) as Record<string, unknown>;

  if (typeof version !== "string" || typeof revision !== "string") return null;

  return VERSION.test(version) && REVISION.test(revision) ? { version, revision } : null;
};

export const parseRelease = (bytes: Uint8Array | null, id: string) =>
  readRelease(parseFile(bytes, id, MOST_CHARACTERS));

/** The release in `<revision>.json`. A copied file can name another revision, and the devices would then get the files of that one. */
export const parseRecord = (bytes: Uint8Array | null, id: string, revision: string) => {
  const release = parseRelease(bytes, id);

  return release?.revision === revision ? release : null;
};

const isShare = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 99;

const OFF: Current = { live: null, rollout: null };

/** A launcher takes a damaged file for updates that are off. */
export const parseCurrent = (bytes: Uint8Array | null, id: string): Current => {
  const file = parseFile(bytes, id, MOST_CHARACTERS);
  const live = readRelease(file);

  if (!live) return OFF;

  const rollout = readRelease(file?.rollout);
  const share = (file?.rollout as { share?: unknown } | undefined)?.share;

  return { live: isNothing(live) ? null : live, rollout: rollout && isShare(share) ? { ...rollout, share } : null };
};

export const writeRelease = (id: string, { version, revision }: Release) =>
  `${JSON.stringify({ id, api: API, version, revision })}\n`;

export const writeCurrent = (id: string, { live, rollout }: Current) =>
  `${JSON.stringify({ id, api: API, ...(live ?? NOTHING), ...(rollout && { rollout }) })}\n`;

export const isOff = ({ live, rollout }: Current) => !live && !rollout;

/** The same files can come back under another version. */
export const isSame = (one: Partial<Release> | null, other: Partial<Release> | null) =>
  one?.revision === other?.revision && one?.version === other?.version;

export const isSameCurrent = (one: Current, other: Current) =>
  isSame(one.live, other.live) && isSame(one.rollout, other.rollout) && one.rollout?.share === other.rollout?.share;

/** Says who gets what, for a person at a terminal. */
export const describe = ({ live, rollout }: Current) => {
  const others = live ? `version ${live.version}` : "the installed version";

  return rollout
    ? `${rollout.share}% of the devices get version ${rollout.version} (${rollout.revision}). The others get ${others}.`
    : `All devices get ${others}.`;
};

/** The next state when the devices of the rollout go back to the live version. */
export const endRollout = ({ live, rollout }: Current): Current => {
  if (!rollout) throw new Problem(409, "This channel has no rollout.");

  return { live, rollout: null };
};

/** The next state when a version goes to this percentage of the devices. With 100, it is the live version. */
export const giveShare = (current: Current, { version, revision }: Release, share: number): Current => {
  const release = { version, revision };

  if (share === 100) return { live: release, rollout: null };
  if (!isShare(share)) throw new Problem(422, "The share must be a whole number from 1 to 100.");
  if (current.live?.revision === revision)
    throw new Problem(409, `All devices already get these files as version ${current.live.version}.`);

  return { live: current.live, rollout: { ...release, share } };
};
