import { manageChannel } from "../../src/manage.js";
import type { Current, Release } from "../../src/current.js";
import { readCode } from "../../src/devices.js";
import { type Device, type Explanation, createCause } from "../../src/explain.js";
import { Problem } from "../../src/problem.js";
import type { Storage, StoredFile } from "../../src/storage.js";
import type { ChannelConfig } from "./config.ts";
import { type Database, getDay, listCounts } from "./database.ts";
import { readIcon } from "./icon.ts";
import { openDeviceNames } from "./devices.ts";
import { type Actor, listActivity, logChannel, readLastLive, readLastRollout } from "./log.ts";

export type { Release };

/** What a test device opens: a version, or what another channel of the same app has. */
export type DeviceTarget = { readonly revision: string } | { readonly name: string; readonly address: string };

type CheckAccess = () => Promise<unknown>;

const DAYS_SHOWN = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

const getFirstDay = () => getDay(new Date(Date.now() - (DAYS_SHOWN - 1) * DAY_MS));

/** A channel with what the dashboard knows about it: who changed it, and how many devices opened it. */
export const openChannel = (config: ChannelConfig, database: Database, storage?: Storage) => {
  const { name, organization, id, address } = config;
  const channel = manageChannel(config, storage);

  const log = (entry: Omit<Parameters<typeof logChannel>[2], "channel">) =>
    logChannel(database, organization, { channel: name, ...entry });

  const names = openDeviceNames(database, organization, name);

  const logOutsideChange = ({ live, rollout }: Current) => {
    const known = readLastLive(database, name);
    const release = { version: live?.version ?? null, revision: live?.revision ?? null };

    if ((known?.revision ?? null) !== release.revision || (known?.version ?? null) !== release.version) {
      log({ action: "changed", ...release });
    }

    const last = readLastRollout(database, name);

    if (rollout) {
      const { version, revision } = rollout;
      const share = String(rollout.share);

      if (last?.revision !== revision || last.version !== version || last.detail !== share)
        log({ action: "rollout", version, revision, detail: share });
    } else if (last) log({ action: "rollout-stopped", version: last.version, revision: last.revision });
  };

  return {
    name,
    organization,
    id,
    address,

    read: async () => {
      const {
        seen: activity,
        devices,
        ...details
      } = await channel.read((current) => {
        logOutsideChange(current);

        return listActivity(database, organization, name);
      });

      const known = names.list();

      return {
        name,
        id,
        address,
        ...details,
        devices: devices.map((device) => ({ ...device, name: known.get(device.code) ?? null })),
        days: Array.from({ length: DAYS_SHOWN }, (_, index) =>
          getDay(new Date(Date.now() - (DAYS_SHOWN - 1 - index) * DAY_MS)),
        ),
        counts: listCounts(database, name, getFirstDay()),
        activity,
      };
    },

    /** Says what one device opens, and why. The dashboard keeps nothing about the device. `others` has the other channels of this app. */
    explain: async (device: Device, others: readonly { readonly address: string }[]): Promise<Explanation> => {
      const explanation = await channel.explain(device, (other) => {
        if ([config, ...others].some(({ address }) => address === other)) return;

        throw new Problem(
          409,
          `This test device gets what ${other} has. The dashboard does not ask this address, because it is not one of its channels for this app. Run quilm explain on your computer.`,
        );
      });
      const { gets, causes } = explanation;

      // The reports of another channel are not about this one, also when both have the same version.
      if (gets?.channel !== address) return explanation;

      const counts = listCounts(database, name, getFirstDay()).filter(({ version }) => version === gets.version);
      const count = (outcome: "opened" | "failed") =>
        counts.reduce((sum, { devices, ...day }) => sum + (day.outcome === outcome ? devices : 0), 0);
      const failed = count("failed");

      if (failed === 0) return explanation;

      const evidence = `Reports of the last ${DAYS_SHOWN} days about version ${gets.version}: ${failed} failed and ${count("opened")} opened.`;

      return { ...explanation, causes: [...causes, createCause("failed-on-others", evidence)] };
    },

    readIcon: async () => {
      const { snapshot, revision } = await channel.openNewest();

      return readIcon(snapshot, revision);
    },

    makeLive: (revision: string, share: number, actor: Actor, checkAccess: CheckAccess) =>
      channel.makeLive(revision, share, {
        checkAccess,
        onDone: (release) =>
          log(
            share === 100
              ? { action: "live", ...actor, ...release }
              : { action: "rollout", ...actor, ...release, detail: String(share) },
          ),
      }),

    stopRollout: (actor: Actor, checkAccess: CheckAccess) =>
      channel.stopRollout({
        checkAccess,
        onDone: ({ version, revision }) => log({ action: "rollout-stopped", ...actor, version, revision }),
      }),

    nameDevice: (text: string, label: string) => names.save(readCode(text), label),

    /** Without a name, the device keeps the one that it has. */
    assignDevice: (
      text: string,
      { target, label }: { readonly target: DeviceTarget; readonly label?: string | undefined },
      actor: Actor,
      checkAccess: CheckAccess,
    ) => {
      const isVersion = "revision" in target;

      return channel.assignDevice(text, isVersion ? target : { channel: target.address }, {
        checkAccess,
        onDone: ({ code, ...assigned }) => {
          if (label !== undefined) names.save(code, label);
          log({
            action: "device-assigned",
            ...actor,
            version: "version" in assigned ? assigned.version : null,
            revision: "revision" in assigned ? assigned.revision : null,
            subject: names.list().get(code) ?? code,
            detail: isVersion ? null : target.name,
          });
        },
      });
    },

    removeDevice: (text: string, actor: Actor, checkAccess: CheckAccess) =>
      channel.removeDevice(text, {
        checkAccess,
        onDone: ({ code }) => {
          const subject = names.list().get(code) ?? code;

          names.remove(code);
          log({ action: "device-removed", ...actor, version: null, revision: null, subject });
        },
      }),

    turnOff: (actor: Actor, checkAccess: CheckAccess) =>
      channel.turnOff({
        onRead: logOutsideChange,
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
