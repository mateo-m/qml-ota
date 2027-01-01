import { expect, test } from "bun:test";

import type { Channel } from "../web/channel.ts";
import { findProblem, readChosen } from "../web/folder.ts";
import { describeRole } from "../web/abilities.ts";
import { formatAgo, formatDevices, getRoleName } from "../web/format.ts";

Object.assign(globalThis, { location: { origin: "http://localhost" } });

// The client of the API reads the address of the page when it loads.
const { countDay, findPrevious, getNextVersion } = await import("../web/channel.ts");
const { readAnswer } = await import("../web/api.ts");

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

  expect(countDay(channel, 0, "opened")).toBe(5);
  expect(countDay(channel, 1, "opened")).toBe(7);
  expect(countDay(channel, 0, "failed")).toBe(1);
});

test("suggests the next version", () => {
  expect(getNextVersion("1.0.9")).toBe("1.0.10");
  expect(getNextVersion("1.0.99999")).toBe("1.0.99999");
});

test("takes the files of a folder without its name and without hidden files", () => {
  const folder = readChosen(
    ["clock/Root.qml", "clock/parts/Hand.qml", "clock/.git/HEAD", "clock/.DS_Store"].map(createFile),
  );

  expect(folder).toMatchObject({ name: "clock", left: 2 });
  expect(folder?.items.map(({ path }) => path)).toEqual(["Root.qml", "parts/Hand.qml"]);
  expect(readChosen([])).toBeNull();
});

test("writes times and counts for a person", () => {
  expect(formatAgo(Date.now() + 5000)).toBe("just now");
  expect(formatAgo(Date.now() - 2 * 60_000)).toBe("2 minutes ago");
  expect(formatAgo(Date.now() - 86_400_000)).toBe("yesterday");
  expect(formatDevices(1)).toBe("1 device");
  expect(formatDevices(1204)).toBe("1,204 devices");
});

test("says why a folder cannot be uploaded", () => {
  const folder = (size: number) => ({
    name: "clock",
    left: 0,
    items: [{ path: "Root.qml", file: Object.defineProperty(new File([], "Root.qml"), "size", { value: size }) }],
  });

  expect(findProblem(null)).toBe("Choose a folder with at least one file.");
  expect(findProblem({ ...folder(1), items: [] })).toBe("Choose a folder with at least one file.");
  expect(findProblem(folder(128 * 1024 * 1024))).toBeNull();
  expect(findProblem(folder(128 * 1024 * 1024 + 1))).toStartWith(
    "This folder has 129 MB, and an upload can have 128 MB.",
  );
});

test("says that the dashboard does not answer", async () => {
  const error = { status: 503, value: new TypeError("Failed to fetch") };

  const failure = await readAnswer(Promise.resolve({ data: null, error })).catch((caught: unknown) => caught);

  expect(failure).toMatchObject({ message: "The dashboard does not answer. Check your connection and try again." });
});
