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
} from "./current.js";
import { DEVICES, DEVICES_BYTES, readCode } from "./devices.js";
import { nameSignedFile } from "./publish.js";
import { rules } from "./rules.js";

const ANSWER_MS = 10_000;

/** As long as the launcher waits for a download without another `downloadTimeout`. */
const FILE_MS = 30_000;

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
  "host-error": {
    kind: "problem",
    reason: "the host answers with an error",
    nextStep: "Look at the log and the access rules of the host. Everyone must be able to read the files.",
  },
  "host-behind": {
    kind: "problem",
    reason: "the host still sends an old current.json",
    nextStep: "Wait a minute and ask again. Then upload current.json again, or clear the cache of the host.",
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

/** What the host must send, for someone who has the files of the channel. */
type Stored = {
  readonly current: Current;
  /** One line for each file of the version that the host does not send as it is. */
  readonly compare: (revision: string) => Promise<readonly string[]>;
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

const get = async (address: string, most: number, milliseconds: number) => {
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(milliseconds) });

    return { status: response.status, bytes: await readAtMost(response, most), silence: null };
  } catch (error) {
    return { status: 0, bytes: null, silence: explainSilence(error, milliseconds) };
  }
};

const getFresh = (address: string, most: number) => get(`${address}?check=${Date.now()}`, most, ANSWER_MS);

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

const readChannel = async (address: string, id: string, code: string) => {
  const { status, bytes, silence } = await getFresh(`${address}${CURRENT}`, MOST_BYTES);
  const place = `${address}${CURRENT}`;
  const nothing = { releases: [], current: null };

  if (silence !== null) return { ...nothing, problem: createCause("host-silent", `${place}: ${silence}`) };
  if (status === 404 || status === 410)
    return { releases: [], current: { live: null, rollout: null }, problem: createCause("no-current", place) };
  if (status !== 200) return { ...nothing, problem: createCause("host-error", `${place}: status ${status}`) };
  if (!bytes) return { ...nothing, problem: createCause("current-damaged", `${place} is too long.`) };

  const text = new TextDecoder().decode(bytes);
  const releases = rules.parse(text, id, code);

  return releases
    ? { releases, current: parseCurrent(bytes, id), problem: null }
    : { ...nothing, problem: explainRefusal(address, text, id) };
};

/** What the list of test devices says about this device. Another channel has no say about test devices. */
const readTarget = async (address: string, id: string, code: string) => {
  const { status, bytes, silence } = await getFresh(`${address}${DEVICES}`, DEVICES_BYTES);
  const place = `${address}${DEVICES}`;
  const nothing: readonly Found[] = [];

  if (rules.isMissing(status)) {
    return { releases: nothing, problem: createCause("devices-missing", `${place}: ${silence ?? `status ${status}`}`) };
  }

  const text = status === 200 && bytes ? new TextDecoder().decode(bytes) : "";
  const target = rules.parseDevice(text, id, code);

  if (!target)
    return { releases: nothing, problem: text.includes(`"${code}"`) ? createCause("devices-damaged", place) : null };

  if ("revision" in target) {
    const { version, revision } = target;

    return {
      releases: [{ version, revision, channel: address, source: "test-device-version" } as const],
      problem: null,
    };
  }

  const { channel } = target;
  const { releases, problem } = await readChannel(channel, id, code);

  return {
    releases: releases.map((release) => ({ ...release, channel, source: "test-device-channel" }) as const),
    problem,
  };
};

const readSigners = (text: string) => {
  try {
    return Object.keys((JSON.parse(text) as { signatures: object }).signatures);
  } catch {
    return [];
  }
};

const shorten = (keys: readonly string[]) => keys.map((key) => `${key.slice(0, 8)}…`).join(", ");

/** Opens the first file of the version as the launcher does. */
const findRefusal = async (
  { channel, version, revision }: Found,
  { id, entry = "Root.qml" }: App,
  keys: readonly string[],
) => {
  const isSigned = keys.length > 0;
  const address = channel + (isSigned ? nameSignedFile(revision) : `${revision}/${entry}`);
  const { status, bytes, silence } = await get(address, MOST_TEXT, FILE_MS);

  if (isSigned && status === 404) return createCause("not-signed", address);
  if (status !== 200) return createCause("file-wrong", `${address}: ${silence ?? `status ${status}`}`);
  if (!isSigned) return null;
  if (!bytes) return createCause("file-wrong", `${address} is too long.`);

  const text = new TextDecoder().decode(bytes);

  try {
    readUpdate(text, { id, version, revision, keys, entry, launcher: "file:///app/ota/signed/files.mjs" });

    return null;
  } catch (error) {
    const signers = readSigners(text);

    if (signers.length > 0 && !signers.some((key) => keys.includes(key)))
      return createCause("other-key", `The version has ${shorten(signers)} and the app has ${shorten(keys)}`);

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

const explainOld = (address: string, served: Current | null, stored: Current | undefined) =>
  !served || !stored || isSameCurrent(served, stored)
    ? null
    : createCause(
        "host-behind",
        `${address}${CURRENT} says: ${describe(served)} The channel says: ${describe(stored)}`,
      );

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
        "Whether the host has the newest current.json and all files of the version. That needs the files of the channel.",
      ]),
  'The device itself: its network, whether the app works with this version, and an update that an app with "keep: true" saved before.',
];

/** Says what a device with this app opens at its next start, and why. It asks the host with the rules of the launcher. */
export const explainDevice = async (app: App, device: Device, stored?: Stored): Promise<Explanation> => {
  const { address, id } = app;
  const { version, revision = "", publicKeys = [], failures = "" } = device;
  const code = device.code ? readCode(device.code) : "";
  const notChecked = listUnchecked(device, stored);

  const conclude = (release: Found | null, causes: readonly Cause[]): Explanation => {
    const from = release && release.channel !== address ? ` of ${release.channel}` : "";
    const gets = release && { version: release.version, revision: release.revision, channel: release.channel };
    const what = release ? `gets version ${release.version}${from}` : `opens the installed version ${version}`;

    return { answer: `This device ${what}, because ${causes[0]?.reason}.`, gets, causes, notChecked };
  };

  const mistake = findMistake({ ...app, ...device });

  if (mistake) return conclude(null, [mistake]);

  const [own, target] = await Promise.all([
    readChannel(address, id, code),
    code ? readTarget(address, id, code) : { releases: [], problem: null },
  ]);
  const record = rules.removeMark(failures);
  const offered = own.releases.map((release): Found => {
    const source = own.current && isSame(release, own.current.rollout) ? "in-rollout" : "live";

    return { ...release, channel: address, source };
  });
  const hints: Cause[] = [];

  /** Why the launcher does not open this release, or null. */
  const findObstacle = async (release: Found) => {
    const count = rules.countFailures(record, release.revision);
    const evidence = `Version ${release.version} failed ${count} ${count === 1 ? "time" : "times"}.`;

    if (!rules.isNewer(release, version, revision))
      return createCause("not-newer", `The channel gives version ${release.version}, and ${version} is installed.`);
    if (count >= rules.MOST_FAILURES) return createCause("failed-on-device", evidence);

    const [refusal, differences] = await Promise.all([
      findRefusal(release, app, publicKeys),
      stored && release.channel === address ? stored.compare(release.revision) : [],
    ]);
    const more = differences.length > MOST_LINES ? [`and ${differences.length - MOST_LINES} more`] : [];
    const wrong = [...differences.slice(0, MOST_LINES), ...more].join("\n");

    if (refusal) return wrong ? createCause("file-wrong", wrong) : refusal;
    if (wrong) hints.push(createCause("file-wrong", wrong));
    if (count > 0) hints.push(createCause("failed-before", evidence));

    return null;
  };

  const missed = own.current && explainMissed(own.current, device, code);
  const obstacles: Cause[] = [];
  let opened: Found | null = null;

  for (const release of rules.addFirst(target.releases, offered)) {
    if (release.source === "live" && missed) obstacles.push(missed);

    const obstacle = await findObstacle(release);

    if (!obstacle) {
      opened = release;
      break;
    }

    obstacles.push(obstacle);
  }

  const old = explainOld(address, own.current, stored?.current);
  const isAbsent = own.problem?.code === "no-current";
  // Only an app with a public key reads and writes this mark.
  const isStopped = record !== failures && device.publicKeys?.length !== 0;
  const general = [
    ...(isStopped
      ? [createCause("stopped-during-check", opened && `The start after that gets version ${opened.version}.`)]
      : []),
    ...(old ? [old] : []),
    ...(own.problem && !isAbsent ? [own.problem] : []),
  ];
  const last = [...hints, ...(target.problem ? [target.problem] : [])];

  if (opened && !isStopped)
    return conclude(opened, [explainSource(opened, own.current, code), ...general, ...obstacles, ...last]);

  const off = stored && isOff(stored.current) ? createCause("updates-off") : own.problem;
  const isOnlyRollout = own.current !== null && !own.current.live && !isAbsent;
  // A device outside the rollout still gets the live version, so a problem with that one decides.
  const refused = [...(missed && !obstacles.includes(missed) ? [missed] : []), ...obstacles].sort(
    (one, other) => Number(other.kind === "problem") - Number(one.kind === "problem"),
  );

  return conclude(null, [
    ...general,
    ...refused,
    ...(off && isAbsent && !old ? [off] : []),
    ...(isOnlyRollout ? [createCause("nothing-live")] : []),
    ...last,
  ]);
};
