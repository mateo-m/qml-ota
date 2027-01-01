import { BlockList, isIP } from "node:net";

import { t } from "elysia";
import type { Static } from "typebox";
import { Value } from "typebox/value";

import { isChannel } from "../../src/channel.js";

const SLUG = "^[a-z0-9][a-z0-9-]*$";

/** A folder in a storage, without a slash at the start or the end. */
const PATH = "^[^/](.*[^/])?$";

const folder = t.Object({
  type: t.Literal("folder"),
  /** The folder that the web server serves at the address of the channel. */
  path: t.String({ minLength: 1 }),
});

const s3 = t.Object({
  type: t.Literal("s3"),
  bucket: t.String({ minLength: 1 }),
  path: t.String({ pattern: PATH }),
});

const github = t.Object({
  type: t.Literal("github"),
  repository: t.String({ pattern: "^[^/]+/[^/]+$" }),
  branch: t.Optional(t.String({ minLength: 1 })),
  path: t.String({ pattern: PATH }),
});

const channels = t.Array(
  t.Object({
    /** The name in the addresses of the dashboard. */
    name: t.String({ pattern: SLUG }),
    /** Only the members of this organization see the channel. */
    organization: t.String({ pattern: SLUG }),
    id: t.String({ minLength: 1 }),
    address: t.String({ minLength: 1 }),
    entry: t.Optional(t.String({ minLength: 1 })),
    storage: t.Union([folder, s3, github]),
  }),
  { minItems: 1 },
);

export type ChannelConfig = Static<typeof channels>[number];

export type StorageConfig = ChannelConfig["storage"];

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("CHANNELS is not valid JSON");
  }
};

/** Reads the `CHANNELS` variable. It throws with the place of the first mistake. */
export const readChannels = (text: string | undefined): readonly ChannelConfig[] => {
  if (!text) throw new Error("Set the CHANNELS variable. The Dashboard page of the wiki has an example.");

  const value = parseJson(text);

  if (!Value.Check(channels, value)) {
    const [mistake] = Value.Errors(channels, value);

    throw new Error(`CHANNELS is not correct at ${mistake?.instancePath || "/"}: ${mistake?.message ?? "unknown"}`);
  }

  const names = value.map(({ name }) => name);
  const wrongAddress = value.find(({ address }) => !isChannel(address));

  if (wrongAddress) throw new Error(`No launcher accepts the address of ${wrongAddress.name}: ${wrongAddress.address}`);
  if (new Set(names).size !== names.length) throw new Error("Two channels in CHANNELS have the same name");

  return value;
};

/** Reads the `TRUSTED_PROXIES` variable: addresses such as `172.17.0.1`, and networks such as `10.0.0.0/8`. */
export const readProxies = (text = "") => {
  const proxies = new BlockList();
  const entries = text.split(",").map((entry) => entry.trim());

  for (const entry of entries.filter((entry) => entry !== "")) {
    const [address = "", prefix, ...rest] = entry.split("/");
    const version = isIP(address);
    const bits = version === 6 ? 128 : 32;
    const isPrefix = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits);

    if (version === 0 || !isPrefix || rest.length > 0) {
      throw new Error(`TRUSTED_PROXIES must have addresses or networks such as 10.0.0.0/8: ${entry}`);
    }

    proxies.addSubnet(address, Number(prefix ?? bits), version === 6 ? "ipv6" : "ipv4");
  }

  return (address: string) => {
    const version = isIP(address);

    return version !== 0 && proxies.check(address, version === 6 ? "ipv6" : "ipv4");
  };
};

/** Reads the address of the dashboard itself. A session over plain HTTP could be stolen on the way. */
export const readUrl = (text: string) => {
  const url = URL.parse(text);
  const isLocal = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (!url || (url.protocol !== "https:" && !isLocal)) {
    throw new Error(`DASHBOARD_URL must start with https:// unless it is on localhost: ${text}`);
  }

  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`DASHBOARD_URL must be an address without a path: ${text}`);
  }

  return url.origin;
};
