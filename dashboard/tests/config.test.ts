import { expect, test } from "bun:test";

import { readAddress } from "../../src/access.js";
import { readChannels, readProxies } from "../server/config.ts";

const channel = {
  name: "clock",
  organization: "acme",
  id: "org.example.clock",
  address: "https://updates.example.org/clock/",
  storage: { type: "folder", path: "/updates/clock" },
};

test("reads the channels", () => {
  const storages = [
    channel.storage,
    { type: "s3", bucket: "updates", path: "clock" },
    { type: "s3", bucket: "updates", path: "a" },
    { type: "github", repository: "octocat/updates", path: "updates/clock" },
    { type: "github", repository: "octocat/updates", path: "a" },
  ];
  const channels = storages.map((storage, index) => ({ ...channel, name: `clock-${index}`, storage }));

  expect(readChannels(JSON.stringify(channels))).toEqual(channels as never);
});

test.each([
  ["nothing", undefined, "Set the CHANNELS variable"],
  ["no JSON", "{", "not valid JSON"],
  ["no channel", "[]", "not correct"],
  ["a wrong name", JSON.stringify([{ ...channel, name: "a b" }]), "/0/name"],
  ["no organization", JSON.stringify([{ ...channel, organization: undefined }]), "/0"],
  [
    "an address without a slash",
    JSON.stringify([{ ...channel, address: "https://updates.example.org/clock" }]),
    "No launcher accepts",
  ],
  ["a name two times", JSON.stringify([channel, channel]), "same name"],
  ...["/clock", "clock/", "/", ""].map(
    (path) =>
      [
        `the path "${path}"`,
        JSON.stringify([{ ...channel, storage: { type: "s3", bucket: "updates", path } }]),
        "/0/storage",
      ] as const,
  ),
  ["an unknown storage", JSON.stringify([{ ...channel, storage: { type: "ftp" } }]), "/0/storage"],
])("refuses %s", (_, text, message) => {
  expect(() => readChannels(text)).toThrow(message);
});

test.each([
  ["https://dashboard.example.org/", "https://dashboard.example.org"],
  ["http://localhost:3000", "http://localhost:3000"],
  ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
])("reads the address %s", (text, origin) => {
  expect(readAddress(text, "DASHBOARD_URL")).toBe(origin);
});

test.each(["http://dashboard.example.org", "dashboard.example.org", "", "https://example.org/dashboard"])(
  "refuses the address %p",
  (text) => {
    expect(() => readAddress(text, "DASHBOARD_URL")).toThrow("DASHBOARD_URL must");
  },
);

test("trusts no proxy without the variable", () => {
  for (const isProxy of [readProxies(undefined), readProxies("")]) {
    expect(isProxy("127.0.0.1")).toBe(false);
    expect(isProxy("192.168.1.9")).toBe(false);
  }
});

test("reads the addresses and the networks of the proxies", () => {
  const isProxy = readProxies("172.17.0.1, 10.0.0.0/8,fd12::/16, ::1");

  for (const address of ["172.17.0.1", "10.1.2.3", "fd12::5", "::1"]) expect(isProxy(address)).toBe(true);
  for (const address of ["172.17.0.2", "11.0.0.1", "fd13::5", "::2", "", "unknown"]) {
    expect(isProxy(address)).toBe(false);
  }
});

test.each(["proxy", "10.0.0.0/33", "10.0.0.0/", "10.0.0.0/8/8", "10.0.0", "::1/129", "10.0.0.0/-1"])(
  "refuses the proxy %p",
  (text) => {
    expect(() => readProxies(text)).toThrow(text);
  },
);
