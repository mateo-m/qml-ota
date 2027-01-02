import { isDeepStrictEqual } from "node:util";

import { MOST_TEXT } from "../qml/signed/format.mjs";
import { readUpdate } from "../qml/signed/check.mjs";
import { explainSilence, readAtMost } from "./answer.js";
import {
  CURRENT,
  type Current,
  MOST_BYTES,
  type Release,
  describe,
  isOff,
  isSame,
  isSameCurrent,
  parseCurrent,
  writeCurrent,
} from "./current.js";
import { DEVICES, DEVICES_BYTES, type Devices, type Target, readCode } from "./devices.js";
import { nameSignedFile } from "./publish.js";
import { rules } from "./rules.js";

/** As long as the launcher waits for all answers about the newest version, and then for that version. An app can set other limits, and a test compares these with the ones of `UpdateLoader.qml`. */
export const LIMITS = { checkTimeout: 3200, downloadTimeout: 30_000 };

/** The launcher counts characters, and one of them has up to 3 bytes. */
const MOST_TEXT_BYTES = MOST_TEXT * 3;

const MOST_LINES = 5;

/** "expected" says how Quilm works, and "problem" is something to repair. `reason` also follows the word "because". */
type Meaning = { readonly kind: "expected" | "problem"; readonly reason: string; readonly nextStep: string | null };

/** Everything that decides what a device opens. The codes are fixed, because agents and scripts read them. */
export const CAUSES = {
  live: { kind: "expected", reason: "it is the live version, and it is newer than the installed one", nextStep: null },
  "in-rollout": {
    kind: "expected",
    reason: "the device is in the part of the devices that gets this version first",
    nextStep: null,
  },
  "test-device-version": {
    kind: "expected",
    reason: "the device is a test device with its own version",
    nextStep: null,
  },
  "test-device-channel": {
    kind: "expected",
    reason: "the device is a test device that gets what another channel has",
    nextStep: null,
  },
  "updates-off": {
    kind: "expected",
    reason: "updates are off for this channel",
    nextStep: "Make a version live to turn updates on.",
  },
  "nothing-live": {
    kind: "expected",
    reason: "the channel has no live version",
    nextStep: "Make a version live, or raise the share of the rollout.",
  },
  "outside-rollout": {
    kind: "expected",
    reason: "the device is not in the part of the devices that gets the newest version",
    nextStep: "Raise the share of the rollout, or make this device a test device.",
  },
  "no-code": {
    kind: "expected",
    reason: "there is no code of the device, and a device without one gets no rollout",
    nextStep:
      "Give the code that the app shows. An app has a code only when its settings have the text property otaDevice.",
  },
  "not-newer": {
    kind: "expected",
    reason: "the version for this device is not newer than the installed one",
    nextStep: "Publish the change with a higher version number.",
  },
  "address-not-https": {
    kind: "problem",
    reason: "the address of the channel does not start with https://",
    nextStep: "Use an https:// address in the app. Only localhost can have http://.",
  },
  "address-not-accepted": {
    kind: "problem",
    reason: "the launcher does not accept the address of the channel",
    nextStep:
      "Use the address of a folder with a slash at the end, such as https://updates.example.com/app/. The path can have letters, digits and - _ . ~ only.",
  },
  "version-not-accepted": {
    kind: "problem",
    reason: "the installed version is not three numbers",
    nextStep: "Set the version property of the launcher to three numbers, such as 1.0.0.",
  },
  "keys-not-accepted": {
    kind: "problem",
    reason: "publicKeys of the app is not a list of public keys",
    nextStep: "Use the 64 characters that quilm key prints for each key.",
  },
  "host-silent": {
    kind: "problem",
    reason: "the host does not answer",
    nextStep: "Check the address, and whether the host runs.",
  },
  "host-slow": {
    kind: "problem",
    reason: "the host does not answer in the time that the launcher waits",
    nextStep:
      "Check the address and the speed of the host, and ask again. With a higher checkTimeout or downloadTimeout, the app waits longer.",
  },
  "host-error": {
    kind: "problem",
    reason: "the host answers with an error",
    nextStep: "Look at the log and the access rules of the host. Everyone must be able to read the files.",
  },
  "host-behind": {
    kind: "problem",
    reason: "the host still sends an old file of the channel",
    nextStep: "Wait a minute and ask again. Then upload the file again, or clear the cache of the host.",
  },
  "no-current": {
    kind: "problem",
    reason: "the host has no current.json at this address, so updates are off or the address is wrong",
    nextStep: "Compare the address with the place of current.json on the host. Make a version live to turn updates on.",
  },
  "current-damaged": {
    kind: "problem",
    reason: "the host sends a current.json that no launcher accepts",
    nextStep:
      "Upload current.json again. If the host sends a page for a file that it does not have, check the address.",
  },
  "other-id": {
    kind: "problem",
    reason: "the channel is for an app with another identifier",
    nextStep: "Publish with --id equal to applicationId of the app, or use the address of the right channel.",
  },
  "other-api": {
    kind: "problem",
    reason: "the channel has a format that this launcher does not know",
    nextStep: "Publish with the version of Quilm that the installed app has.",
  },
  "devices-missing": {
    kind: "problem",
    reason: "the host does not send its list of test devices",
    nextStep: "Ask again. An app that saved an update keeps it until the host sends the list.",
  },
  "devices-damaged": {
    kind: "problem",
    reason: "the list of test devices names this device, but no launcher accepts the list",
    nextStep: "Give the test device its version again, and upload devices.json.",
  },
  "not-signed": {
    kind: "problem",
    reason: "the version has no signature, and the app has a public key",
    nextStep: "Publish the version again with the private key of the app.",
  },
  "other-key": {
    kind: "problem",
    reason: "the version is signed with a key that the app does not have",
    nextStep: "Publish the version again with the private key of the app.",
  },
  "file-wrong": {
    kind: "problem",
    reason: "the host does not send all files of the version as they were published",
    nextStep: "Upload the files of this version again. Also check the name of the entry file.",
  },
  "failed-before": {
    kind: "problem",
    reason: "the version failed on this device before",
    nextStep: `Look at the log of the app. After ${rules.MOST_FAILURES} failures, the device skips this version.`,
  },
  "failed-on-device": {
    kind: "problem",
    reason: "the version failed too often on this device, so the device skips it",
    nextStep: "Repair the app, and publish it with a higher version number.",
  },
  "failed-on-others": {
    kind: "problem",
    reason: "devices reported that this version failed",
    nextStep: "Look at the log of the app. Make an older version live to take this one away.",
  },
  "stopped-during-check": {
    kind: "problem",
    reason: "the last start of the app ended while it checked an update, so the next start does not check",
    nextStep: "Start the app twice. If this comes back, the signed update is too large for the device.",
  },
} as const satisfies Record<string, Meaning>;

export type CauseCode = keyof typeof CAUSES;

export type Cause = Meaning & { readonly code: CauseCode; readonly evidence: string | null };

export type Explanation = {
  /** One sentence for a person. */
  readonly answer: string;
  /** What the device opens, or null for the installed version. */
  readonly gets: (Release & { readonly channel: string }) | null;
  /** The first one decides. */
  readonly causes: readonly Cause[];
  readonly notChecked: readonly string[];
};

/** What a person knows about a device. Nothing of it goes to the host or into a file. */
export type Device = {
  /** The version of the installed app, and not the one of an update. */
  readonly version: string;
  readonly revision?: string | undefined;
  readonly code?: string | undefined;
  readonly publicKeys?: readonly string[] | undefined;
  /** The text of `otaFailures` in the settings of the app. */
  readonly failures?: string | undefined;
};

type App = { readonly id: string; readonly address: string; readonly entry?: string | undefined };

/** Throws for the channel of a test device that this computer must not ask. The host names it, and somebody can break into the host. */
export type CheckOther = (channel: string) => void;

/** What the host must send, for someone who has the files of the channel. */
type Stored = {
  readonly current: Current;
  readonly devices: Devices;
  /** One line for each file of the version that the host does not send as it is. */
  readonly compare: (revision: string) => Promise<readonly string[]>;
  readonly checkOther?: CheckOther | undefined;
};

type Found = Release & {
  readonly channel: string;
  readonly source: "live" | "in-rollout" | "test-device-version" | "test-device-channel";
};

export const createCause = (code: CauseCode, evidence: string | null = null): Cause => ({
  code,
  ...CAUSES[code],
  evidence,
});

export const hasProblem = ({ causes }: Explanation) => causes.some(({ kind }) => kind === "problem");

const get = async (address: string, most: number, signal: AbortSignal, limit: number) => {
  try {
    const response = await fetch(address, { signal });

    return { status: response.status, bytes: await readAtMost(response, most), silence: null, isLate: false };
  } catch (error) {
    const isLate = error instanceof Error && error.name === "TimeoutError";
    const silence = isLate ? `There was no full answer after ${limit / 1000} seconds.` : explainSilence(error, limit);

    return { status: 0, bytes: null, silence, isLate };
  }
};

const getFresh = (address: string, most: number, signal: AbortSignal) =>
  get(`${address}?check=${Date.now()}`, most, signal, LIMITS.checkTimeout);

const startCheck = () => AbortSignal.timeout(LIMITS.checkTimeout);

const explainStatus = (status: number) =>
  `status ${status}${status === 403 ? ". Some hosts answer so for a file that they do not have." : ""}`;

/** Why no launcher accepts this `current.json`. The text is from a host, so the evidence repeats only a short part of it. */
const explainRefusal = (address: string, text: string, id: string) => {
  const place = `${address}${CURRENT}`;

  try {
    const file = JSON.parse(text) as { id?: unknown; api?: unknown } | null;

    if (typeof file?.id !== "string") return createCause("current-damaged", `${place} has no identifier of an app.`);

    if (file.id !== id) {
      const other = JSON.stringify(file.id.slice(0, 100));

      return createCause("other-id", `${place} has ${other}, and the app has ${JSON.stringify(id)}.`);
    }

    if (file.api !== 1) return createCause("other-api", `${place} does not have "api": 1.`);

    return createCause("current-damaged", `${place} is too long, or has no valid version and revision.`);
  } catch {
    return createCause("current-damaged", `${place} is ${text.trimStart().startsWith("<") ? "a page" : "not JSON"}.`);
  }
};

const readChannel = async (address: string, id: string, code: string, signal: AbortSignal) => {
  const { status, bytes, silence, isLate } = await getFresh(`${address}${CURRENT}`, MOST_BYTES, signal);
  const place = `${address}${CURRENT}`;
  const nothing = { releases: [], current: null };

  if (silence !== null)
    return { ...nothing, problem: createCause(isLate ? "host-slow" : "host-silent", `${place}: ${silence}`) };
  if (status === 404 || status === 410)
    return { releases: [], current: { live: null, rollout: null }, problem: createCause("no-current", place) };
  if (status !== 200) return { ...nothing, problem: createCause("host-error", `${place}: ${explainStatus(status)}`) };
  if (!bytes) return { ...nothing, problem: createCause("current-damaged", `${place} is too long.`) };

  const text = new TextDecoder().decode(bytes);
  const releases = rules.parse(text, id, code);

  return releases
    ? { releases, current: parseCurrent(bytes, id), problem: null }
    : { ...nothing, problem: explainRefusal(address, text, id) };
};

/** What the list of test devices says about this device. */
const readList = async ({ address, id }: App, code: string, signal: AbortSignal) => {
  const { status, bytes, silence } = await getFresh(`${address}${DEVICES}`, DEVICES_BYTES, signal);
  const place = `${address}${DEVICES}`;

  if (rules.isMissing(status))
    return { target: null, problem: createCause("devices-missing", `${place}: ${silence ?? explainStatus(status)}`) };

  const text = status === 200 && bytes ? new TextDecoder().decode(bytes) : "";
  const target = rules.parseDevice(text, id, code);

  return { target, problem: !target && text.includes(`"${code}"`) ? createCause("devices-damaged", place) : null };
};

/** The versions for a test device. Another channel has no say about test devices. */
const findAssigned = async (
  { address, id }: App,
  code: string,
  target: Target | null,
  signal: AbortSignal,
  checkOther?: CheckOther,
): Promise<{ readonly releases: readonly Found[]; readonly problem: Cause | null }> => {
  if (!target) return { releases: [], problem: null };
  if ("revision" in target)
    return { releases: [{ ...target, channel: address, source: "test-device-version" }], problem: null };

  const { channel } = target;

  checkOther?.(channel);

  const { releases, problem } = await readChannel(channel, id, code, signal);
  const hasNothing = releases.length === 0 && (!problem || problem.code === "no-current");

  return {
    releases: releases.map((release) => ({ ...release, channel, source: "test-device-channel" })),
    problem: hasNothing
      ? createCause("nothing-live", `${channel}${CURRENT} has no version for this test device.`)
      : problem,
  };
};

/** Only what looks like a key, because the text is from a host and can end up in a terminal. */
const readSigners = (text: string) => {
  try {
    const { signatures } = JSON.parse(text) as { signatures: object };

    return Object.keys(signatures).filter((key) => /^[a-f0-9]{64}$/.test(key));
  } catch {
    return [];
  }
};

const listFirst = (lines: readonly string[]) => [
  ...lines.slice(0, MOST_LINES),
  ...(lines.length > MOST_LINES ? [`and ${lines.length - MOST_LINES} more`] : []),
];

const shorten = (keys: readonly string[]) => listFirst(keys.map((key) => `${key.slice(0, 8)}…`)).join(", ");

/** Opens the first file of the version as the launcher does. */
const findRefusal = async (
  { channel, version, revision }: Found,
  { id, entry = "Root.qml" }: App,
  keys: readonly string[],
) => {
  const isSigned = keys.length > 0;
  const address = channel + (isSigned ? nameSignedFile(revision) : `${revision}/${entry}`);
  const limit = LIMITS.downloadTimeout;
  const { status, bytes, silence, isLate } = await get(address, MOST_TEXT_BYTES, AbortSignal.timeout(limit), limit);

  if (isLate)
    return createCause("host-slow", `${address}: ${silence} The launcher then tries no other version of this channel.`);
  if (isSigned && status === 404) return createCause("not-signed", address);
  if (status !== 200) {
    const note = isSigned && status === 403 ? " Without this file, the version has no signature." : "";

    return createCause("file-wrong", `${address}: ${silence ?? explainStatus(status)}${note}`);
  }
  if (!bytes) return createCause("file-wrong", `${address} is too long.`);
  if (!isSigned) return null;

  const text = new TextDecoder().decode(bytes);

  try {
    readUpdate(text, { id, version, revision, keys, entry, launcher: "file:///app/ota/signed/files.mjs" });

    return null;
  } catch (error) {
    const signers = readSigners(text);

    if (signers.length > 0 && !signers.some((key) => keys.includes(key)))
      return createCause("other-key", `The version has ${shorten(signers)} and the app has ${shorten(keys)}.`);

    return createCause("file-wrong", `${address}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const findMistake = ({ address, version, publicKeys = [] }: App & Device) => {
  if (!rules.isVersion(version)) return createCause("version-not-accepted", version);
  if (publicKeys.length > 0 && !rules.areKeys(publicKeys))
    return createCause("keys-not-accepted", publicKeys.join(", "));
  if (rules.isChannel(address)) return null;

  return createCause(
    rules.isChannel(address.replace(/^http:/i, "https:")) ? "address-not-https" : "address-not-accepted",
    address,
  );
};

const explainMissed = ({ live, rollout }: Current, { version, revision = "" }: Device, code: string) => {
  if (!rollout || !rules.isNewer(rollout, version, revision)) return null;

  const group = code && rules.getGroup(code, rollout.revision);

  if (group === "") return createCause("no-code", describe({ live, rollout }));
  if (group < rollout.share) return null;

  return createCause(
    "outside-rollout",
    `Version ${rollout.version} goes to the devices with a number below ${rollout.share}. This device has the number ${group}.`,
  );
};

const explainSource = ({ source, version, channel }: Found, current: Current | null, code: string) => {
  const { rollout } = current ?? {};

  if (source === "test-device-channel") return createCause(source, channel);
  if (source !== "in-rollout" || !rollout) return createCause(source, `The channel gives version ${version}.`);

  return createCause(
    source,
    `Version ${version} goes to the devices with a number below ${rollout.share}. This device has the number ${rules.getGroup(code, rollout.revision)}.`,
  );
};

const listUnchecked = ({ code, publicKeys, failures }: Device, stored: Stored | undefined) => [
  ...(code ? [] : ["Whether this is a test device or in a rollout. Give the code of the device."]),
  ...(publicKeys
    ? []
    : ["The signature. An app with publicKeys opens only signed versions. Give the public keys of the app."]),
  ...(failures === undefined
    ? [
        `Failures on this device. After ${rules.MOST_FAILURES} of them, it skips a version. Give the text of otaFailures in the settings of the app.`,
      ]
    : []),
  ...(stored
    ? []
    : [
        "The other files of the version, and whether current.json is the newest one. A version can fail when one of its files is missing. That check needs the files of the channel.",
      ]),
  'The device itself: its network, whether the app works with this version, and an update that an app with "keep: true" saved before.',
];

const describeResult = ({ address }: App, { version }: Device, release: Found | null, first: Cause | undefined) => {
  if (!release) return `This device opens the installed version ${version}`;

  const name = release.channel === address ? release.version : `${release.version} of ${release.channel}`;

  if (first?.kind === "problem") return `This device tries version ${name}, but the version can fail`;

  return `This device gets version ${name}`;
};

/** Says what a device with this app opens at its next start, and why. It asks the host with the rules of the launcher. */
export const explainDevice = async (app: App, device: Device, stored?: Stored): Promise<Explanation> => {
  const { address, id } = app;
  const { version, revision = "", publicKeys = [], failures = "" } = device;
  const code = device.code ? readCode(device.code) : "";

  const conclude = (release: Found | null, causes: readonly Cause[], unchecked: readonly string[] = []) => {
    const [first] = causes;

    return {
      answer: `${describeResult(app, device, release, first)}, because ${first?.reason}.`,
      gets: release && { version: release.version, revision: release.revision, channel: release.channel },
      causes,
      notChecked: [...unchecked, ...listUnchecked(device, stored)],
    };
  };

  const mistake = findMistake({ ...app, ...device });

  if (mistake) return conclude(null, [mistake]);

  // Like the launcher, it asks for one file after the other, and all of them have one time limit.
  const signal = startCheck();
  const own = await readChannel(address, id, code, signal);
  const list = code && own.problem?.code !== "host-slow" ? await readList(app, code, signal) : null;
  const assigned = await findAssigned(app, code, list?.target ?? null, signal, stored?.checkOther);
  const offered = own.releases.map((release): Found => {
    const source = own.current && isSame(release, own.current.rollout) ? "in-rollout" : "live";

    return { ...release, channel: address, source };
  });
  const releases = rules.addFirst(assigned.releases, offered);

  const record = rules.removeMark(failures);
  const isBroken = (release: Release) => rules.countFailures(record, release.revision) >= rules.MOST_FAILURES;
  const hints: Cause[] = [];
  const risks: Cause[] = [];

  /** Why the launcher does not open this release, or null. */
  const findObstacle = async (release: Found) => {
    const count = rules.countFailures(record, release.revision);
    const evidence = `Version ${release.version} failed ${count} ${count === 1 ? "time" : "times"}.`;

    if (!rules.isNewer(release, version, revision))
      return createCause("not-newer", `The channel gives version ${release.version}, and ${version} is installed.`);
    if (isBroken(release)) return createCause("failed-on-device", evidence);

    const [refusal, differences] = await Promise.all([
      findRefusal(release, app, publicKeys),
      stored && release.channel === address ? stored.compare(release.revision) : [],
    ]);
    const lines = differences.filter((line) => !refusal?.evidence?.includes(line));
    const wrong = listFirst(lines).join("\n");

    if (wrong && refusal?.code === "file-wrong") return { ...refusal, evidence: `${refusal.evidence}\n${wrong}` };
    // An app with a public key opens only the signed file, so another file cannot stop it.
    if (wrong) (refusal || publicKeys.length > 0 ? hints : risks).push(createCause("file-wrong", wrong));
    if (!refusal && count > 0) hints.push(createCause("failed-before", evidence));

    return refusal;
  };

  const missed = own.current && explainMissed(own.current, device, code);
  const obstacles: Cause[] = [];
  const refused: Found[] = [];
  const slow = new Set<string>();
  let opened: Found | null = null;

  for (const release of releases) {
    if (slow.has(release.channel)) {
      refused.push(release);
      continue;
    }

    if (release.source === "live" && missed) obstacles.push(missed);

    const obstacle = await findObstacle(release);

    if (!obstacle) {
      opened = release;
      break;
    }

    obstacles.push(obstacle);
    refused.push(release);
    if (obstacle.code === "host-slow") slow.add(release.channel);
  }

  const expected = stored?.devices[code] ?? null;
  const isOldList = stored !== undefined && list !== null && !isDeepStrictEqual(list.target, expected);
  const old = [
    ...(stored && own.current && !isSameCurrent(own.current, stored.current)
      ? [
          createCause(
            "host-behind",
            `${address}${CURRENT} says: ${describe(own.current)} The channel says: ${describe(stored.current)}`,
          ),
        ]
      : []),
    ...(isOldList
      ? [
          list.problem ??
            createCause("host-behind", `The channel says something else about this device than ${address}${DEVICES}.`),
        ]
      : []),
  ];

  /** What the device would open with the files that the host must send. */
  const findExpected = async ({ current, checkOther }: Stored) => {
    const first = isOldList ? await findAssigned(app, code, expected, startCheck(), checkOther) : assigned;
    const own = rules.parse(writeCurrent(id, current), id, code) ?? [];
    const others = own.map((release) => ({ ...release, channel: address }));

    return rules
      .addFirst<Release & { readonly channel: string }>(first.releases, others)
      .find(
        (release) =>
          rules.isNewer(release, version, revision) &&
          !isBroken(release) &&
          !refused.some((other) => other.channel === release.channel && isSame(other, release)),
      );
  };

  const isBehind = stored !== undefined && old.length > 0 && !isSame((await findExpected(stored)) ?? null, opened);
  const isAbsent = own.problem?.code === "no-current";
  // Only an app with a public key reads and writes this mark.
  const isStopped = record !== failures && device.publicKeys?.length !== 0;
  const general = [
    ...(isStopped
      ? [createCause("stopped-during-check", opened && `The start after that gets version ${opened.version}.`)]
      : []),
    ...(isBehind ? old : []),
    ...(own.problem && !isAbsent ? [own.problem] : []),
  ];
  const last = [
    ...hints,
    ...(list?.problem && !old.includes(list.problem) ? [list.problem] : []),
    ...(isBehind ? [] : old),
  ];
  const other = assigned.problem ? [assigned.problem] : [];
  const unchecked = [
    ...(device.revision === undefined && releases.some((release) => release.version === version)
      ? [
          `The revision. An app that sets it also gets other files with the same version ${version}. Give the revision property of the launcher.`,
        ]
      : []),
    ...(stored && list?.target && "channel" in list.target
      ? [`The files of ${list.target.channel}. Ask about that channel to compare them.`]
      : []),
  ];

  if (opened && !isStopped)
    return conclude(
      opened,
      [...risks, explainSource(opened, own.current, code), ...general, ...obstacles, ...other, ...last],
      unchecked,
    );

  const off = stored && isOff(stored.current) ? createCause("updates-off") : own.problem;
  const isOnlyRollout = own.current !== null && !own.current.live && !isAbsent;
  // A device outside the rollout still gets the live version, so a problem with that one decides.
  const reasons = [...(missed && !obstacles.includes(missed) ? [missed] : []), ...obstacles, ...other].sort(
    (one, other) => Number(other.kind === "problem") - Number(one.kind === "problem"),
  );

  return conclude(
    null,
    [
      ...general,
      ...reasons,
      ...(off && isAbsent && !isBehind ? [off] : []),
      ...(isOnlyRollout ? [createCause("nothing-live")] : []),
      ...risks,
      ...last,
    ],
    unchecked,
  );
};
