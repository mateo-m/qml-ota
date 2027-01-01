/** The server writes this header itself, so a visitor cannot invent it. */
export const ADDRESS_HEADER = "x-dashboard-client";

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
