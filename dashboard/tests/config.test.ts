import { expect, test } from "bun:test";

import { readChannels, readUrl } from "../server/config.ts";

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
  expect(readUrl(text)).toBe(origin);
});

test.each(["http://dashboard.example.org", "dashboard.example.org", "", "https://example.org/dashboard"])(
  "refuses the address %p",
  (text) => {
    expect(() => readUrl(text)).toThrow("DASHBOARD_URL must");
  },
);
