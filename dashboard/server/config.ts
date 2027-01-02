import { BlockList, isIP } from "node:net";

import { type ChannelConfig as AnyChannelConfig, readChannels as readAnyChannels } from "../../src/config.js";

/** Every channel of a dashboard has an organization, because only its members see the channel. */
export type ChannelConfig = AnyChannelConfig & { readonly organization: string };

/** Reads the `CHANNELS` variable. It throws with the place of the first mistake. */
export const readChannels = (text: string | undefined): readonly ChannelConfig[] => {
  if (!text) throw new Error("Set the CHANNELS variable. The Dashboard page of the wiki has an example.");

  return readAnyChannels(text, "CHANNELS").map(({ organization, ...channel }, index) => {
    if (organization === undefined) {
      throw new Error(`CHANNELS is not correct at /${index}/organization: the dashboard needs an organization`);
    }

    return { ...channel, organization };
  });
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
