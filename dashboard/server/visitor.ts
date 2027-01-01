import { BlockList } from "node:net";

/** The server writes this header itself, so a visitor cannot invent it. */
export const ADDRESS_HEADER = "x-dashboard-client";

const NEARBY = new BlockList();

for (const [network, prefix] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["169.254.0.0", 16],
  ["100.64.0.0", 10],
] as const) {
  NEARBY.addSubnet(network, prefix);
}
NEARBY.addAddress("::1", "ipv6");
NEARBY.addSubnet("fc00::", 7, "ipv6");
NEARBY.addSubnet("fe80::", 10, "ipv6");

const isNearby = (address: string) => NEARBY.check(address, address.includes(":") ? "ipv6" : "ipv4");

export type AddressReader = { readonly requestIP: (request: Request) => { readonly address: string } | null };

/** A proxy adds the address that it saw at the end of the header. A visitor from the internet can invent the header, so it counts only from a proxy on this computer or in its private network. */
export const getAddress = (request: Request, server: AddressReader | null) => {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();

  // Only the tests have no server.
  if (!server) return forwarded ?? "";

  const address = server.requestIP(request)?.address.replace(/^::ffff:/i, "") ?? "";

  return forwarded && isNearby(address) ? forwarded : address;
};

// A browser names the ones that it is built on too, so the order matters.
const BROWSERS = [
  ["Edge", /\bEdg(e|A|iOS)?\//],
  ["Opera", /\bOPR\//],
  ["Samsung Internet", /\bSamsungBrowser\//],
  ["Firefox", /\b(Firefox|FxiOS)\//],
  ["Chrome", /\b(Chrome|CriOS)\//],
  ["Safari", /\bSafari\//],
] as const;

const SYSTEMS = [
  ["iPhone", /\biPhone\b/],
  ["iPad", /\biPad\b/],
  ["Android", /\bAndroid\b/],
  ["Windows", /\bWindows\b/],
  ["ChromeOS", /\bCrOS\b/],
  ["Mac", /\bMacintosh\b/],
  ["Linux", /\bLinux\b/],
] as const;

const findName = (names: readonly (readonly [string, RegExp])[], text: string) =>
  names.find(([, pattern]) => pattern.test(text))?.[0];

/** For example "Firefox on Windows". */
export const describeBrowser = (userAgent: string) => {
  const browser = findName(BROWSERS, userAgent);
  const system = findName(SYSTEMS, userAgent);

  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? null);
};

export const readVisitor = (headers: Headers) => ({
  address: headers.get(ADDRESS_HEADER),
  browser: describeBrowser(headers.get("user-agent") ?? ""),
});

export type Visitor = ReturnType<typeof readVisitor>;
