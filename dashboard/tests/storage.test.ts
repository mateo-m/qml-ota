import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Storage, createStorage } from "../server/storage.ts";
import { createGitHub } from "./github.ts";

const TOKEN = "a-token-for-the-test";

const github = createGitHub(TOKEN);

const folder = mkdtempSync(join(tmpdir(), "qml-ota-storage-"));

// Before the first storage exists, or a test would write to the real GitHub.
process.env.GITHUB_API_URL = github.address;
process.env.GITHUB_TOKEN = TOKEN;

afterAll(async () => {
  await github.close();
  rmSync(folder, { recursive: true, force: true });
});

const text = (value: string) => new TextEncoder().encode(value);

const readBuffer = async (storage: Storage, path: string) =>
  Buffer.from((await (await storage.open()).read(path)) ?? "missing");

const IMAGE = new Uint8Array([0x89, 0x50, 0xff, 0x00, 0x0d, 0x0a]);

const stores: Record<string, () => Storage> = {
  folder: () => createStorage({ type: "folder", path: join(folder, "clock") }),
  github: () => createStorage({ type: "github", repository: "octocat/updates", path: "updates/clock" }),
  // A real S3 server, for example versitygw, with an empty bucket named "updates".
  ...(process.env.S3_ENDPOINT && { s3: () => createStorage({ type: "s3", bucket: "updates", path: "updates/clock" }) }),
};

describe.each(Object.entries(stores))("the %s storage", (_, create) => {
  let storage: Storage;

  beforeEach(() => {
    storage = create();
  });

  test("starts empty", async () => {
    const snapshot = await storage.open();

    expect(snapshot.paths).toEqual([]);
    expect(await snapshot.read("current.json")).toBeNull();
  });

  test("keeps the bytes of each file", async () => {
    await storage.write(
      [
        { path: "abc/Root.qml", bytes: text("é\r\nItem {}") },
        { path: "abc/parts/hand.png", bytes: IMAGE },
        { path: "abc.json", bytes: text("\uFEFF{}") },
      ],
      "Upload 1.0.1",
    );

    expect([...(await storage.open()).paths].sort()).toEqual(["abc.json", "abc/Root.qml", "abc/parts/hand.png"]);
    expect(await readBuffer(storage, "abc/Root.qml")).toEqual(Buffer.from("é\r\nItem {}"));
    expect(await readBuffer(storage, "abc/parts/hand.png")).toEqual(Buffer.from(IMAGE));
    expect(await readBuffer(storage, "abc.json")).toEqual(Buffer.from("\uFEFF{}"));
  });

  test("replaces and removes one file", async () => {
    await storage.write([{ path: "current.json", bytes: text("first") }], "Make 1.0.1 live");
    await storage.write([{ path: "current.json", bytes: text("second") }], "Make 1.0.2 live");
    expect((await readBuffer(storage, "current.json")).toString()).toBe("second");

    await storage.remove("current.json", "Turn updates off");
    expect([...(await storage.open()).paths].sort()).toEqual(["abc.json", "abc/Root.qml", "abc/parts/hand.png"]);
  });
});

describe("the github storage", () => {
  const storage = createStorage({ type: "github", repository: "octocat/updates", path: "updates/clock" });

  const write = (value: string) => storage.write([{ path: "current.json", bytes: text(value) }], `Write ${value}`);

  test("keeps the other files of the branch, and says what changed", async () => {
    await write("one");
    expect(github.listPaths()).toContain("README.md");
    expect(github.getMessage()).toBe("Write one");
  });

  test("changes nothing for the same file", async () => {
    await write("same");
    await storage.write([{ path: "current.json", bytes: text("same") }], "again");
    expect(github.getMessage()).toBe("Write same");
  });

  test("asks only for the head when nothing changed", async () => {
    await readBuffer(storage, "current.json");
    github.requests.length = 0;
    await readBuffer(storage, "current.json");
    expect(github.requests).toEqual(["GET /ref"]);
  });

  test("does not overwrite a change from someone else", async () => {
    github.setBeforeMove(() => {
      github.setBeforeMove(null);
      github.changeFromOutside();
    });

    expect(await write("two").catch(String)).toContain("Someone else changed the branch");
    await write("three");
    expect(github.listPaths()).toContain("other.txt");
  });

  test("finds a branch with any name", async () => {
    const other = createStorage({
      type: "github",
      repository: "octocat/updates",
      branch: "feature/release#1",
      path: "updates/clock",
    });

    await other.write([{ path: "current.json", bytes: text("four") }], "Write four");
    expect(String(await readBuffer(other, "current.json"))).toBe("four");
  });

  test("says why GitHub refuses a request", async () => {
    process.env.GITHUB_TOKEN = "wrong";

    try {
      expect(await storage.open().catch(String)).toContain("Bad credentials (401)");
    } finally {
      process.env.GITHUB_TOKEN = TOKEN;
    }
  });
});

describe("a host of files that stops in the middle", () => {
  const ANSWERS = {
    "before its answer": () => new Promise<Response>(() => undefined),
    "in its answer": () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(text("{")),
        }),
      ),
  };

  test.each(Object.entries(ANSWERS))("does not hold up the next change (%s)", async (_, fetch) => {
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms / 1000));
    const { GITHUB_API_URL } = process.env;

    process.env.GITHUB_API_URL = silent.url.origin;

    const storage = createStorage({ type: "github", repository: "octocat/updates", path: "updates/clock" });

    process.env.GITHUB_API_URL = GITHUB_API_URL;

    try {
      expect(await storage.open().catch(String)).toContain("GitHub did not answer within 1 minute. Try again.");
    } finally {
      spy.mockRestore();
      await silent.stop(true);
    }
  });
});
