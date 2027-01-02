import { isChannel } from "./channel.js";
import { API, type Release, parseFile, readRelease } from "./current.js";
import { Problem } from "./problem.js";

export const DEVICES = "devices.json";

// The launcher makes the codes with the same letters in `qml/release.js`, and a test compares the two.
const CODE = /^[ACDEFGHJKMNPQRTUVWXY34679]{8}$/;

const MOST_DEVICES = 100;

/** A launcher refuses a longer `devices.json`. */
const MOST_CHARACTERS = 65_536;

/** A character has at most 4 bytes. */
export const DEVICES_BYTES = 4 * MOST_CHARACTERS;

/** What one test device opens: a version of this channel, or whatever another channel of the same app has. */
export type Target = Release | { readonly channel: string };

export type Devices = Readonly<Record<string, Target>>;

/** The code as the launcher shows it, also from a person who types it in lowercase or with spaces. */
export const readCode = (text: string) => {
  const code = text.replaceAll(/[\s-]/g, "").toUpperCase();

  if (!CODE.test(code))
    throw new Problem(422, `This is not a device code: ${text}. Use the 8 characters from the app.`);

  return code;
};

const readTarget = (value: unknown): Target | null => {
  const channel = (value as { channel?: unknown } | null)?.channel;

  return typeof channel === "string" && isChannel(channel) ? { channel } : readRelease(value);
};

/** A launcher takes a damaged file for an empty list. */
export const parseDevices = (bytes: Uint8Array | null, id: string): Devices => {
  const devices = parseFile(bytes, id, MOST_CHARACTERS)?.devices;

  if (!devices || typeof devices !== "object") return {};

  return Object.fromEntries(
    Object.entries(devices).flatMap(([code, value]) => {
      const target = CODE.test(code) ? readTarget(value) : null;

      return target ? [[code, target]] : [];
    }),
  );
};

export const addDevice = (devices: Devices, code: string, target: Target): Devices => {
  if ("channel" in target && !isChannel(target.channel))
    throw new Problem(422, `No launcher accepts this address of a channel: ${target.channel}`);

  const next = { ...devices, [code]: target };

  if (Object.keys(next).length > MOST_DEVICES)
    throw new Problem(409, `A channel can have ${MOST_DEVICES} test devices. Remove one first.`);

  return next;
};

export const removeDevice = (devices: Devices, code: string): Devices => {
  const { [code]: removed, ...others } = devices;

  if (!removed) throw new Problem(404, `${code} is not a test device of this channel.`);

  return others;
};

export const writeDevices = (id: string, devices: Devices) => {
  const text = `${JSON.stringify({ id, api: API, devices })}\n`;

  if (text.length > MOST_CHARACTERS)
    throw new Problem(409, "The list of test devices is too long for a launcher. Remove a device first.");

  return text;
};
