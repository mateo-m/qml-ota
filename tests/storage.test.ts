import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Storage, createStorage } from "../src/storage.js";
import { answerEndlessly } from "./endless.js";
import { createGitHub } from "./github.js";
import { shortenMinutes } from "./minutes.js";

const TOKEN = "a-token-for-the-test";

const github = createGitHub(TOKEN);

const folder = mkdtempSync(join(tmpdir(), "quilm-storage-"));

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

const write = async (storage: Storage, path: string, value: string, message = `Write ${value}`) =>
  storage.write([{ path, bytes: text(value) }], message, await storage.open());

const IMAGE = new Uint8Array([0x89, 0x50, 0xff, 0x00, 0x0d, 0x0a]);

const stores: Record<string, (name: string) => Storage> = {
  folder: (name) => createStorage({ type: "folder", path: join(folder, name) }),
  github: (name) => createStorage({ type: "github", repository: "octocat/updates", path: `updates/${name}` }),
  // A real S3 server, for example versitygw, with a bucket named "updates".
  ...(process.env.S3_ENDPOINT && {
    s3: (name) => createStorage({ type: "s3", bucket: "updates", path: `updates/${name}` }),
  }),
};

describe.each(Object.entries(stores))("the %s storage", (_, create) => {
  let storage: Storage;

  beforeEach(() => {
    storage = create(crypto.randomUUID());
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
      await storage.open(),
    );

    expect([...(await storage.open()).paths].sort()).toEqual(["abc.json", "abc/Root.qml", "abc/parts/hand.png"]);
    expect(await readBuffer(storage, "abc/Root.qml")).toEqual(Buffer.from("é\r\nItem {}"));
    expect(await readBuffer(storage, "abc/parts/hand.png")).toEqual(Buffer.from(IMAGE));
    expect(await readBuffer(storage, "abc.json")).toEqual(Buffer.from("\uFEFF{}"));
  });

  test("leaves out a file that is longer than the reader takes", async () => {
    await storage.write([{ path: "icon.png", bytes: IMAGE }], "Add an icon", await storage.open());

    const snapshot = await storage.open();

    expect(await snapshot.read("icon.png", IMAGE.length - 1)).toBeNull();
    expect(await snapshot.read("icon.png", IMAGE.length)).toEqual(Buffer.from(IMAGE));
  });

  test("keeps to the limit when a file grows after the list", async () => {
    await write(storage, "icon.svg", "small");

    const snapshot = await storage.open();

    await write(storage, "icon.svg", "larger than before");
    expect((await snapshot.read("icon.svg", 5))?.length ?? 0).toBeLessThanOrEqual(5);
  });

  test("replaces and removes one file", async () => {
    await write(storage, "abc.json", "{}");
    await write(storage, "current.json", "first");
    await write(storage, "current.json", "second");
    expect((await readBuffer(storage, "current.json")).toString()).toBe("second");

    await storage.remove("current.json", "Turn updates off", await storage.open());
    expect([...(await storage.open()).paths]).toEqual(["abc.json"]);
  });
});

describe("the github storage", () => {
  const storage = createStorage({ type: "github", repository: "octocat/updates", path: "updates/clock" });

  test("keeps the other files of the branch, and says what changed", async () => {
    await write(storage, "current.json", "one");
    expect(github.listPaths()).toContain("README.md");
    expect(github.getMessage()).toBe("Write one");
  });

  test("changes nothing for the same file", async () => {
    await write(storage, "current.json", "same");
    await write(storage, "current.json", "same", "again");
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

    expect(await write(storage, "current.json", "two").catch(String)).toContain("Someone else changed the branch");
    await write(storage, "current.json", "three");
    expect(github.listPaths()).toContain("other.txt");
  });

  test("does not overwrite a file that changed after someone looked at it", async () => {
    const seen = await storage.open();
    const files = [{ path: "current.json", bytes: text("old") }];

    github.changeFromOutside("updates/clock/current.json");
    expect(await storage.write(files, "Write old", seen).catch(String)).toContain("Someone else changed the branch");
    expect(await storage.remove("current.json", "Remove", seen).catch(String)).toContain("Someone else changed");
    expect(String(await readBuffer(storage, "current.json"))).toBe("from outside");
  });

  test("accepts a change after someone changed another file", async () => {
    const seen = await storage.open();

    github.changeFromOutside("another.txt");
    await storage.write([{ path: "current.json", bytes: text("new") }], "Write new", seen);
    expect(String(await readBuffer(storage, "current.json"))).toBe("new");
    expect(github.listPaths()).toContain("another.txt");
  });

  test("finds a branch with any name", async () => {
    const other = createStorage({
      type: "github",
      repository: "octocat/updates",
      branch: "feature/release#1",
      path: "updates/clock",
    });

    await write(other, "current.json", "four");
    expect(String(await readBuffer(other, "current.json"))).toBe("four");
  });

  describe("in a branch with too many files for one list", () => {
    const REVISIONS = ["aaa", "bbb", "ccc", "ddd"];

    const VERSIONS = REVISIONS.flatMap((name) => [`${name}.json`, `${name}/Root.qml`, `${name}/parts/Hand.qml`]).sort();

    const large = createStorage({ type: "github", repository: "octocat/updates", path: "large/clock" });

    beforeEach(async () => {
      for (const path of ["large/clock-beta/current.json", "large/weather/abc/Root.qml"])
        github.changeFromOutside(path);
      await large.write(
        [...VERSIONS, "current.json"].map((path) => ({ path, bytes: text(path) })),
        "Upload",
        await large.open(),
      );
      github.changeFromOutside(`large/weather/${crypto.randomUUID()}.json`);
      github.setMostListed(3);
    });

    afterEach(() => {
      github.setMostListed(Number.POSITIVE_INFINITY);
      github.setMostRequests(Number.POSITIVE_INFINITY);
    });

    test("goes back to an older version, and turns updates off", async () => {
      await write(large, "current.json", "older");
      expect(String(await readBuffer(large, "current.json"))).toBe("older");
      expect(String(await readBuffer(large, "ccc/parts/Hand.qml"))).toBe("ccc/parts/Hand.qml");
      await large.remove("current.json", "Turn updates off", await large.open());
      expect([...(await large.open()).paths].sort()).toEqual(VERSIONS);
      expect(github.listPaths()).toContain("large/clock-beta/current.json");
    });

    test("does not ask again for the versions that did not change", async () => {
      await large.open();
      github.changeFromOutside("large/clock/current.json");
      github.requests.length = 0;
      await large.open();
      // Two for each of the branch, "large" and "large/clock".
      expect(github.requests.filter((request) => request === "GET /trees")).toHaveLength(6);
    });

    test("goes on after a try that GitHub stopped", async () => {
      const other = createStorage({ type: "github", repository: "octocat/updates", path: "large/clock" });

      // The branch itself, two for each of the three folders above the versions, and two of the four versions.
      github.setMostRequests(9);
      await expect(other.open()).rejects.toThrow("API rate limit exceeded");
      github.setMostRequests(Number.POSITIVE_INFINITY);
      github.requests.length = 0;
      expect((await other.open()).paths).toContain("ddd/parts/Hand.qml");
      expect(github.requests.filter((request) => request === "GET /trees")).toHaveLength(8);
    });

    test("says so when GitHub cannot list a single folder", async () => {
      github.setMostListed(3, 3);
      await expect(large.open()).rejects.toThrow("has a folder with too many files for GitHub to list");
    });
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

test("the github storage stops an answer without an end", async () => {
  let status = 200;
  const broken = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: ({ url }) => {
      if (url.includes("/git/ref/")) return Response.json({ object: { sha: "a" } });
      if (url.includes("/git/trees/")) {
        return Response.json({ tree: [{ path: "updates/clock/icon.svg", type: "blob", sha: "b", size: 5 }] });
      }

      return new Response(answerEndlessly().body, { status });
    },
  });
  const { GITHUB_API_URL } = process.env;

  process.env.GITHUB_API_URL = broken.url.origin;

  const storage = createStorage({ type: "github", repository: "octocat/updates", path: "updates/clock" });

  process.env.GITHUB_API_URL = GITHUB_API_URL;

  try {
    const snapshot = await storage.open();

    expect(await snapshot.read("icon.svg").catch(String)).toContain("GitHub sent too much for octocat/updates");
    status = 500;
    expect(await snapshot.read("icon.svg").catch(String)).toContain("Internal Server Error (500)");
  } finally {
    await broken.stop(true);
  }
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
    const spy = shortenMinutes(1000);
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

describe("the s3 storage", () => {
  const { S3Client } = Bun;

  const keys = { accessKeyId: "test", secretAccessKey: "a-secret-for-the-test", region: "us-east-1" };

  // Bun reads the S3_* variables only when it starts.
  const openStorage = (endpoint: string) => {
    const open = (options: Bun.S3Options) => new S3Client({ ...options, ...keys, endpoint });

    // The types of the spy do not know a class.
    spyOn(Bun, "S3Client").mockImplementation(open as never);

    return createStorage({ type: "s3", bucket: "updates", path: "updates/clock" });
  };

  const NOTHING = { paths: [], read: async () => null };

  const changes: Record<string, (storage: Storage) => Promise<void>> = {
    write: (storage) => storage.write([{ path: "current.json", bytes: text("{}") }], "Write", NOTHING),
    remove: (storage) => storage.remove("current.json", "Remove", NOTHING),
  };

  afterEach(() => mock.restore());

  test.each(Object.entries(changes))("stops a change that takes too long (%s)", async (_, change) => {
    const stopped = Promise.withResolvers<string>();
    const silent = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ signal }) => {
        signal.addEventListener("abort", () => stopped.resolve("stopped"));

        return new Promise<Response>(() => undefined);
      },
    });

    shortenMinutes(300);

    try {
      expect(await change(openStorage(silent.url.origin)).catch(String)).toContain("did not answer within 1 minute");
      expect(await Promise.race([stopped.promise, Bun.sleep(1000)])).toBe("stopped");
    } finally {
      await silent.stop(true);
    }
  });

  test.each(Object.entries(changes))("says why the host refuses a change (%s)", async (_, change) => {
    const strict = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }),
    });

    try {
      expect(await change(openStorage(strict.url.origin)).catch(String)).toContain(
        "The S3 storage refused the change: AccessDenied (403)",
      );
    } finally {
      await strict.stop(true);
    }
  });

  test.each(Object.entries(changes))("does not wait for an answer without an end (%s)", async (_, change) => {
    const stopped = Promise.withResolvers<string>();
    let status = 200;
    const broken = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ signal }) => {
        signal.addEventListener("abort", () => stopped.resolve("stopped"));

        return new Response(answerEndlessly().body, { status });
      },
    });

    try {
      const storage = openStorage(broken.url.origin);

      await change(storage);
      expect(await Promise.race([stopped.promise, Bun.sleep(1000)])).toBe("stopped");
      status = 500;
      expect(await change(storage).catch(String)).toContain("The S3 storage refused the change: Internal Server Error");
    } finally {
      await broken.stop(true);
    }
  });

  const list =
    "<ListBucketResult><Contents><Key>updates/clock/icon.svg</Key><Size>5</Size></Contents></ListBucketResult>";

  test("stops a download that takes too long", async () => {
    const stopped = Promise.withResolvers<string>();
    const slow = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ url, signal }) => {
        if (!url.includes("icon.svg")) return new Response(list);
        signal.addEventListener("abort", () => stopped.resolve("stopped"));

        return answerEndlessly();
      },
    });

    shortenMinutes(300);

    try {
      const snapshot = await openStorage(slow.url.origin).open();

      expect(await snapshot.read("icon.svg").catch(String)).toContain("did not answer within 1 minute. Try again.");
      expect(await Promise.race([stopped.promise, Bun.sleep(1000)])).toBe("stopped");
    } finally {
      await slow.stop(true);
    }
  });

  test.each([
    ["is gone", 404, "NoSuchKey", null],
    ["the host keeps back", 403, "AccessDenied", "The S3 storage refused the request: AccessDenied (403)"],
  ])("reads a file that %s after the list", async (_, status, code, answer) => {
    const host = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ url }) =>
        url.includes("icon.svg") ? new Response(`<Error><Code>${code}</Code></Error>`, { status }) : new Response(list),
    });

    try {
      const snapshot = await openStorage(host.url.origin).open();
      const read = await snapshot.read("icon.svg").catch((error: Error) => error.message);

      expect(read).toBe(answer);
    } finally {
      await host.stop(true);
    }
  });

  test("stops a download that is longer than the list says", async () => {
    const grown = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ url }) => (url.includes("icon.svg") ? answerEndlessly() : new Response(list)),
    });

    try {
      const snapshot = await openStorage(grown.url.origin).open();

      expect(snapshot.paths).toEqual(["icon.svg"]);
      expect(await snapshot.read("icon.svg", 10_000)).toBeNull();
    } finally {
      await grown.stop(true);
    }
  });

  test("sends only a few files at once, and the last one alone", async () => {
    const sent: string[] = [];
    let open = 0;
    let most = 0;
    const slow = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async ({ url }) => {
        most = Math.max(most, ++open);
        await Bun.sleep(5);
        sent.push(`${new URL(url).pathname.split("/").at(-1)} ${open--}`);

        return new Response();
      },
    });
    const files = Array.from({ length: 30 }, (_, index) => ({ path: `${index}.qml`, bytes: text("Item {}") }));

    try {
      await openStorage(slow.url.origin).write(
        [...files, { path: "current.json", bytes: text("{}") }],
        "Write",
        NOTHING,
      );
    } finally {
      await slow.stop(true);
    }

    expect(sent).toHaveLength(31);
    expect(sent.at(-1)).toBe("current.json 1");
    expect(most).toBe(8);
  });
});
