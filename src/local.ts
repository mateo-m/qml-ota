import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  CURRENT,
  REVISION,
  endRollout,
  giveShare,
  isOff,
  parseCurrent,
  parseRelease,
  writeCurrent,
} from "./current.js";
import { DEVICES, type Target, addDevice, parseDevices, readCode, removeDevice, writeDevices } from "./devices.js";
import { replaceFile } from "./publish.js";

/** The rollout and the test devices of a channel in a local folder. */
export const openLocalChannel = (folder: string) => {
  const read = (name: string) => {
    const path = join(folder, name);

    return existsSync(path) ? readFileSync(path) : null;
  };

  const names = existsSync(folder) ? readdirSync(folder) : [];
  const record = names.find((name) => name.endsWith(".json") && REVISION.test(name.slice(0, -".json".length)));

  if (!record) throw new Error(`There is no published version in ${folder}. Run quilm publish first`);

  const { id } = JSON.parse(String(read(record))) as { id: string };
  const readCurrent = () => parseCurrent(read(CURRENT), id);
  const readDevices = () => parseDevices(read(DEVICES), id);

  return {
    readCurrent,
    readDevices,

    /** With 100, the version of the rollout goes to all devices. With 0, the rollout ends without it. */
    changeShare: (share: number) => {
      const before = readCurrent();
      const stopped = endRollout(before);
      const after = share === 0 || !before.rollout ? stopped : giveShare(before, before.rollout, share);

      if (isOff(after)) rmSync(join(folder, CURRENT));
      else replaceFile(join(folder, CURRENT), writeCurrent(id, after));
    },

    assign: (code: string, target: { readonly revision: string } | { readonly channel: string }) => {
      const release = "revision" in target ? parseRelease(read(`${target.revision}.json`), id) : null;

      if ("revision" in target && !release) throw new Error(`There is no version ${target.revision} in ${folder}`);

      const next: Target = release ?? (target as { readonly channel: string });

      replaceFile(join(folder, DEVICES), writeDevices(id, addDevice(readDevices(), readCode(code), next)));
    },

    remove: (code: string) =>
      replaceFile(join(folder, DEVICES), writeDevices(id, removeDevice(readDevices(), readCode(code)))),
  };
};
