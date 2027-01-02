import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { QueryClient } from "@tanstack/svelte-query";

import { createKeyPair } from "../../src/sign.js";
import type { Channel } from "../web/channel.ts";
import { describeRole } from "../web/abilities.ts";
import { formatAgo, formatDevices, formatLogDay, formatShare, getRoleName } from "../web/format.ts";

Object.assign(globalThis, { location: { origin: "http://localhost" }, window: {} });

// The clients of the API and of the sign-in read these when they load.
const { countDay, findPrevious, getNextVersion, isLive, listDays, uploadMutation } = await import("../web/channel.ts");
const { findProblem, readChosen, readDropped } = await import("../web/folder.ts");
const { readAnswer } = await import("../web/api.ts");
const { createForget, sessionQuery } = await import("../web/session.ts");

const FIRST = { version: "1.0.0", revision: "aaaaaaaaaaaa", isSigned: false };
const SECOND = { version: "1.0.1", revision: "bbbbbbbbbbbb", isSigned: false };

/** Newest first, as the server sends them. */
const createChannel = (live: typeof FIRST | null, activity: readonly { action: string; revision: string | null }[]) =>
  ({
    live,
    versions: [SECOND, FIRST],
    activity: activity.map((entry) => ({ ...entry, at: Date.now() })),
  }) as unknown as Channel;

const createFile = (path: string) =>
  Object.defineProperty(new File(["x"], path.split("/").at(-1) ?? ""), "webkitRelativePath", { value: path });

test.each([
  ["another person signs in", "grace", null],
  ["the same person comes back with single sign-on", "ada", "acme"],
])("forgets what the page loaded when %s", (_, id, ssoOrganizationId) => {
  const client = new QueryClient();
  const forget = createForget(() => client);
  const open = (user: { id: string; ssoOrganizationId: string | null }) => {
    client.setQueryData<unknown>(sessionQuery.queryKey, { status: "signed-in", user });
    forget({ queryKey: sessionQuery.queryKey });
  };

  client.setQueryData(["apps"], ["Robot"]);
  open({ id: "ada", ssoOrganizationId: null });
  open({ id: "ada", ssoOrganizationId: null });
  expect(client.getQueryData<unknown>(["apps"])).toEqual(["Robot"]);
  open({ id, ssoOrganizationId });
  expect(client.getQueryData(["apps"])).toBeUndefined();
});

test("goes back to the version that was live before", () => {
  const first = { action: "live", revision: FIRST.revision };
  const second = { action: "live", revision: SECOND.revision };

  expect(findPrevious(createChannel(SECOND, [second, first]))).toEqual(FIRST);
  expect(findPrevious(createChannel(FIRST, [first]))).toBeUndefined();
  expect(findPrevious(createChannel(SECOND, [second, { action: "live", revision: "cccccccccccc" }]))).toBeUndefined();
  expect(
    findPrevious(createChannel(FIRST, [first, { action: "uploaded", revision: SECOND.revision }])),
  ).toBeUndefined();
});

test.each(["constructor", "toString", "Release manager"])(
  "shows the role %s as its name and what it can do",
  (name) => {
    expect(getRoleName(name)).toBe(name);
    expect(describeRole({ name, abilities: ["upload"] })).toBe("Upload versions.");
    expect(getRoleName("owner")).toBe("Owner");
  },
);

test("adds the devices of all versions for one day", () => {
  const channel = {
    days: ["2026-01-30", "2026-01-31"],
    counts: [
      { day: "2026-01-30", version: "1.0.0", outcome: "opened", devices: 7 },
      { day: "2026-01-31", version: "1.0.0", outcome: "opened", devices: 2 },
      { day: "2026-01-31", version: "1.0.1", outcome: "opened", devices: 3 },
      { day: "2026-01-31", version: "1.0.1", outcome: "failed", devices: 1 },
    ],
  } as unknown as Channel;

  expect(countDay(channel, "2026-01-31", "opened")).toBe(5);
  expect(countDay(channel, "2026-01-30", "opened")).toBe(7);
  expect(countDay(channel, "2026-01-31", "failed")).toBe(1);
});

test("adds the same day of two channels, also when one of them is a day ahead", () => {
  const create = (days: readonly string[]) =>
    ({
      days,
      live: FIRST,
      counts: days.map((day, index) => ({ day, version: "1.0.0", outcome: "opened", devices: index + 1 })),
    }) as unknown as Channel;

  expect(listDays([create(["2026-01-30", "2026-01-31"]), create(["2026-01-31", "2026-02-01"])])).toEqual([
    { day: "2026-01-30", live: 1, other: 0, failed: 0 },
    { day: "2026-01-31", live: 3, other: 0, failed: 0 },
  ]);
});

test("is live only with the same version number", () => {
  const channel = createChannel(FIRST, []);

  expect(isLive(channel, FIRST)).toBe(true);
  expect(isLive(channel, { ...FIRST, version: "1.0.2" })).toBe(false);
});

test("suggests the next version", () => {
  expect(getNextVersion("1.0.9")).toBe("1.0.10");
  expect(getNextVersion("1.0.99999")).toBe("1.0.99999");
});

test("takes the files of a folder without its name and without hidden files", () => {
  const folder = readChosen(
    ["clock/Root.qml", "clock/parts/Hand.qml", "clock/.git/HEAD", "clock/.DS_Store"].map(createFile),
  );

  expect(folder).toMatchObject({ name: "clock", hasHidden: true });
  expect(folder?.items.map(({ path }) => path)).toEqual(["Root.qml", "parts/Hand.qml"]);
  expect(readChosen([])).toBeNull();
});

/** What the browser gives for a folder in a drop. */
const createEntry = (name: string, content: readonly unknown[] | (() => never)) => ({
  name,
  isDirectory: true,
  createReader: () => {
    const parts = typeof content === "function" ? content() : [content, []];

    return { readEntries: (resolve: (part: unknown) => void) => resolve(parts.shift()) };
  },
});

const drop = (entry: unknown) => readDropped({ items: [{ webkitGetAsEntry: () => entry }] } as unknown as DataTransfer);

test("does not open what is hidden in a dropped folder", async () => {
  const file = (name: string) => ({
    name,
    isFile: true,
    file: (resolve: (file: File) => void) => resolve(new File(["x"], name)),
  });
  const refuse = (): never => {
    throw new Error("The page opened a hidden folder");
  };
  const parts = createEntry("parts", [file("Hand.qml")]);
  const folder = await drop(createEntry("clock", [file("Root.qml"), parts, createEntry(".git", refuse)]));

  expect(folder).toMatchObject({ name: "clock", hasHidden: true });
  expect(folder?.items.map(({ path }) => path)).toEqual(["Root.qml", "parts/Hand.qml"]);
  expect(await drop(createEntry("clock", [file("Root.qml")]))).toMatchObject({ hasHidden: false });
});

test("writes times and counts for a person", () => {
  expect(formatAgo(Date.now() + 5000)).toBe("just now");
  expect(formatAgo(Date.now() - 2 * 60_000)).toBe("2 minutes ago");
  expect(formatAgo(Date.now() - 86_400_000)).toBe("yesterday");
  expect(formatDevices(1)).toBe("1 device");
  expect(formatDevices(1204)).toBe("1,204 devices");
});

test("rounds a share down", () => {
  expect(formatShare(29, 100)).toBe("29%");
  expect(formatShare(999, 1000)).toBe("99%");
  expect(formatShare(7, 7)).toBe("100%");
});

describe("a day", () => {
  const zone = process.env.TZ;

  // In Paris, 29 March 2026 has 23 hours, and 25 October 2026 has 25.
  beforeAll(() => {
    process.env.TZ = "Europe/Paris";
  });

  afterAll(() => {
    setSystemTime();
    process.env.TZ = zone ?? "UTC";
  });

  test.each([
    ["2026-06-12T08:00", "2026-06-10T10:00", "2 days ago"],
    ["2026-06-12T08:00", "2026-06-11T07:00", "yesterday"],
    ["2026-06-12T08:00", "2026-06-11T20:00", "12 hours ago"],
    ["2026-06-12T08:00", "2026-06-05T09:00", "7 days ago"],
    ["2026-06-12T08:00", "2026-06-04T09:00", "Jun 4, 2026"],
    ["2026-03-30T12:00", "2026-03-28T13:00", "2 days ago"],
  ])("counts by the calendar: at %s, %s is %s", (now, at, text) => {
    setSystemTime(new Date(now));
    expect(formatAgo(new Date(at).getTime())).toBe(text);
  });

  test.each([
    ["2026-03-30T00:30", "2026-03-29T12:00", "Yesterday"],
    ["2026-03-30T00:30", "2026-03-28T23:45", "Mar 28, 2026"],
    ["2026-10-25T23:30", "2026-10-24T12:00", "Yesterday"],
    ["2026-10-25T23:30", "2026-10-25T00:15", "Today"],
  ])("has a name when the clock changes: at %s, %s is %s", (now, at, text) => {
    setSystemTime(new Date(now));
    expect(formatLogDay(new Date(at).getTime())).toBe(text);
  });
});

test("says why a folder cannot be uploaded", () => {
  const folder = (size: number) => ({
    name: "clock",
    hasHidden: false,
    items: [{ path: "Root.qml", file: Object.defineProperty(new File([], "Root.qml"), "size", { value: size }) }],
  });

  expect(findProblem(null)).toBe("Choose a folder with at least one file.");
  expect(findProblem({ ...folder(1), items: [] })).toBe("Choose a folder with at least one file.");
  expect(findProblem(folder(128 * 1024 * 1024))).toBeNull();
  expect(findProblem(folder(128 * 1024 * 1024 + 1))).toStartWith(
    "This folder has 129 MB, and an upload can have 128 MB.",
  );
});

test("sends nothing of a folder with a private key", async () => {
  const request = spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const upload = (files: Record<string, string>) => {
    const items = Object.entries(files).map(([path, text]) => ({ path, file: new File([text], path) }));
    const { mutationFn } = uploadMutation("clock");

    return mutationFn?.({ version: "1.0.0", folder: { name: "clock", items, hasHidden: false } }, {} as never).catch(
      String,
    );
  };

  try {
    expect(await upload({ "Root.qml": "Item {}", "keys/ota.pem": createKeyPair().privateKey })).toContain(
      "keys/ota.pem has a private key. Nothing was uploaded.",
    );
    expect(request).not.toHaveBeenCalled();

    await upload({ "Root.qml": "Item {}" });
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
  }
});

test("says that the dashboard does not answer", async () => {
  const error = { status: 503, value: new TypeError("Failed to fetch") };

  const failure = await readAnswer(Promise.resolve({ data: null, error })).catch((caught: unknown) => caught);

  expect(failure).toMatchObject({ message: "The dashboard does not answer. Check your connection and try again." });
});
