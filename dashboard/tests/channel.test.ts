import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { createStorage } from "../../src/storage.js";
import { openChannel } from "../server/channel.ts";
import { getDay, openDatabase } from "../server/database.ts";
import { reports } from "../server/schema.ts";
import { type Host, ID, ORIGIN, createDashboard, createFiles, createHost, readJson } from "./host.ts";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(async () => {
  host = createHost();
  dashboard = createDashboard(host);
  await dashboard.createAccount();
});

afterEach(() => host.close());

const readCurrent = () => JSON.parse(readFileSync(join(host.channelFolder, "current.json"), "utf-8")) as unknown;

const makeLive = (revision: string) => dashboard.send("PUT", "/api/channels/clock/live", { revision });

const ACTOR = { person: "octocat", email: "octocat@example.com", address: null, browser: null };

const tellNobody = () => undefined;

const FILES = { "Root.qml": "import QtQuick 2.15\nItem {}\n" };

const allow = async () => undefined;

const changeRole = async (name: string, role: string) => {
  const { members } = await readJson<{ members: { id: string; name: string }[] }>(
    dashboard.send("GET", "/api/organizations/acme/people"),
  );
  const id = members.find((member) => member.name === name)?.id;

  expect((await dashboard.send("PUT", `/api/organizations/acme/members/${id}/role`, { role })).status).toBe(204);
};

describe("a channel", () => {
  test("is empty before the first version", async () => {
    expect(await dashboard.read()).toMatchObject({
      live: null,
      served: { status: "same" },
      versions: [],
      unnamed: 0,
      activity: [],
    });
  });

  test("has the versions of the publisher, the newest first", async () => {
    for (const version of ["1.0.9", "1.0.10", "1.0.2"]) host.publish(version);

    const channel = await dashboard.read();

    expect(channel.versions.map(({ version }) => version)).toEqual(["1.0.10", "1.0.9", "1.0.2"]);
    expect(channel.live?.version).toBe("1.0.2");
    expect(channel.activity).toMatchObject([{ action: "changed", version: "1.0.2", person: null }]);
    expect((await dashboard.read()).activity).toHaveLength(1);
  });

  test("reads only a few versions at once", async () => {
    for (let patch = 1; patch <= 20; patch++) host.publish(`1.0.${patch}`);

    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    let open = 0;
    let most = 0;
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        open: async () => {
          const snapshot = await storage.open();

          return {
            ...snapshot,
            read: async (path) => {
              most = Math.max(most, ++open);
              await Bun.sleep(1);
              open--;

              return snapshot.read(path);
            },
          };
        },
      },
    );

    expect((await channel.read()).versions).toHaveLength(20);
    expect(most).toBe(8);
  });

  test("answers a change that waits for longer than an idle connection can", async () => {
    const storage = createStorage({ type: "folder", path: host.channelFolder });
    const slow = createDashboard(host, {
      store: {
        ...storage,
        remove: async (...change) => {
          await Bun.sleep(8000);
          await storage.remove(...change);
        },
      },
    });

    host.publish("1.0.1");
    await slow.createAccount();

    const { server } = slow.app.listen({ hostname: "127.0.0.1", port: 0, idleTimeout: 1 });

    try {
      const answer = await fetch(new URL("/api/channels/clock/live", server?.url), {
        method: "DELETE",
        headers: { ...ORIGIN, Cookie: [...slow.owner.cookies].map((pair) => pair.join("=")).join("; ") },
      });

      expect(answer.status).toBe(204);
    } finally {
      await server?.stop(true);
    }
  }, 20_000);

  test("counts the versions that an older publisher wrote", async () => {
    const revision = host.publish("1.0.1");

    host.publish("1.0.2");
    rmSync(join(host.channelFolder, `${revision}.json`));
    expect(await dashboard.read()).toMatchObject({ versions: [{ version: "1.0.2" }], unnamed: 1 });
  });

  test("tells when the host sends something else", async () => {
    const other = createHost();

    try {
      host.publish("1.0.2");
      other.publish("1.0.1");
      expect((await createSignedIn(other.address).then(({ read }) => read())).served).toEqual({
        status: "behind",
        version: "1.0.1",
      });
      rmSync(join(other.channelFolder, "current.json"));
      expect((await createSignedIn(other.address).then(({ read }) => read())).served).toEqual({
        status: "behind",
        version: null,
      });
      writeFileSync(join(other.channelFolder, "current.json"), "<!doctype html>");
      expect((await createSignedIn(other.address).then(({ read }) => read())).served).toEqual({
        status: "error",
        reason: "It sends a file that no launcher accepts.",
      });
    } finally {
      await other.close();
    }
    expect((await createSignedIn(other.address).then(({ read }) => read())).served).toEqual({
      status: "error",
      reason: "There is no connection to it (ECONNREFUSED).",
    });
  });
});

const createSignedIn = async (address: string) => {
  const created = createDashboard(host, { address });

  await created.createAccount();

  return created;
};

describe("make live", () => {
  test("goes back to an older version", async () => {
    const first = host.publish("1.0.1");
    const before = readCurrent();

    host.publish("1.0.2");
    expect((await makeLive(first)).status).toBe(200);
    expect(readCurrent()).toEqual(before);
    expect(await dashboard.read()).toMatchObject({ live: { version: "1.0.1" }, served: { status: "same" } });
    expect((await dashboard.read()).activity[0]).toMatchObject({ action: "live", version: "1.0.1", person: "octocat" });
  });

  test("has an activity of its own for each person who does the same at the same moment", async () => {
    const release = host.publish("1.0.1");
    const answers = await Promise.all([makeLive(release), makeLive(release)]);
    const { activity } = await dashboard.read();

    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(activity).toHaveLength(2);
    expect(new Set(activity.map(({ id }) => id)).size).toBe(2);
  });

  test("keeps the live version when the host misses a file", async () => {
    const other = createHost();

    try {
      const first = host.publish("1.0.1");

      host.publish("1.0.2");
      other.publish("1.0.1");
      rmSync(join(other.channelFolder, first, "parts", "Hand.qml"));

      const behind = await createSignedIn(other.address);
      const answer = await behind.send("PUT", "/api/channels/clock/live", { revision: first });

      expect(answer.status).toBe(409);
      expect(((await answer.json()) as { details: string[] }).details.join()).toContain("parts/Hand.qml");
      expect(readCurrent()).toMatchObject({ version: "1.0.2" });
    } finally {
      await other.close();
    }
  });

  test("keeps the live version when the host or the storage misses a part", async () => {
    const other = createHost();

    try {
      const first = host.publish("1.0.1", FILES);

      host.publish("1.0.2");
      other.publish("1.0.1", FILES);

      const list = join(host.channelFolder, `${first}.parts.json`);
      const { files } = JSON.parse(readFileSync(list, "utf8")) as { files: { hash: string }[] };
      const part = `parts/${files[0]?.hash}.json`;
      const behind = await createSignedIn(other.address);

      for (const folder of [other.channelFolder, host.channelFolder]) {
        rmSync(join(folder, part));

        const answer = await behind.send("PUT", "/api/channels/clock/live", { revision: first });

        expect(answer.status).toBe(409);
        expect(await answer.text()).toContain(part);
      }

      for (const damaged of ["{", '{"files":[]}', '{"files":[{"hash":"../current"}]}']) {
        writeFileSync(list, damaged);
        expect(await readJson(makeLive(first))).toMatchObject({
          message: `The storage holds a damaged file: ${first}.parts.json. Nothing changed. Publish this version again.`,
        });
      }

      expect(readCurrent()).toMatchObject({ version: "1.0.2" });
      // Both ways to publish repair it.
      expect((await dashboard.upload("1.0.1", FILES)).status).toBe(200);
      expect((await makeLive(first)).status).toBe(200);
      writeFileSync(list, "{");
      host.publish("1.0.1", FILES);
      host.publish("1.0.2");
      expect((await makeLive(first)).status).toBe(200);
    } finally {
      await other.close();
    }
  });

  test("refuses a version without its entry file", async () => {
    const first = host.publish("1.0.1");

    host.publish("1.0.2");
    rmSync(join(host.channelFolder, first), { recursive: true });

    const answer = await makeLive(first);

    expect(answer.status).toBe(409);
    expect(await readJson(answer)).toMatchObject({ message: expect.stringContaining("Root.qml") as string });
    expect(readCurrent()).toMatchObject({ version: "1.0.2" });
  });

  describe("with a host that takes long", () => {
    let slow: Bun.Server<undefined>;

    let asked: PromiseWithResolvers<void>;

    let answers: PromiseWithResolvers<void>;

    beforeEach(async () => {
      asked = Promise.withResolvers();
      answers = Promise.withResolvers();
      slow = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async ({ url }) => {
          asked.resolve();
          await answers.promise;

          return fetch(new URL(new URL(url).pathname, host.address));
        },
      });
      dashboard = await createSignedIn(`${slow.url.origin}/clock/`);
    });

    afterEach(() => slow.stop(true));

    test("does not undo a change that someone makes during the check", async () => {
      const first = host.publish("1.0.1");

      host.publish("1.0.2");

      const answer = makeLive(first);

      await asked.promise;
      expect((await dashboard.send("DELETE", "/api/channels/clock/live")).status).toBe(204);
      answers.resolve();
      expect((await answer).status).toBe(409);
      expect(host.list()).not.toContain("current.json");
    });

    test("does not undo a new version with the same files", async () => {
      const first = host.publish("1.0.1");
      const files = createFiles("1.0.2");

      host.publish("1.0.2", files);

      const answer = makeLive(first);

      await asked.promise;
      host.publish("1.0.3", files);
      answers.resolve();
      expect((await answer).status).toBe(409);
      expect(readCurrent()).toMatchObject({ version: "1.0.3" });
    });

    test("stops after some time", async () => {
      const first = host.publish("1.0.1");
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms / 1000));

      host.publish("1.0.2");

      try {
        const answer = await makeLive(first);

        expect(answer.status).toBe(409);
        expect(await readJson(answer)).toMatchObject({ message: expect.stringContaining("2 minutes") as string });
        expect(readCurrent()).toMatchObject({ version: "1.0.2" });
      } finally {
        spy.mockRestore();
        answers.resolve();
      }
    });

    test("does nothing for a person who loses the role during the check", async () => {
      const first = host.publish("1.0.1");
      const ada = await dashboard.createPerson("admin", "ada");

      host.publish("1.0.2");

      const answer = ada.send("PUT", "/api/channels/clock/live", { revision: first });

      await asked.promise;
      await changeRole("ada", "member");
      answers.resolve();
      expect((await answer).status).toBe(403);
      expect(readCurrent()).toMatchObject({ version: "1.0.2" });
    });

    test("turns updates off while the page waits for the host", async () => {
      host.publish("1.0.1");

      const read = dashboard.read();

      await asked.promise;
      expect((await dashboard.send("DELETE", "/api/channels/clock/live")).status).toBe(204);
      expect(host.list()).not.toContain("current.json");
      answers.resolve();
      expect((await read).live).toMatchObject({ version: "1.0.1" });
    });
  });

  test("does not turn updates off for a person who loses the role while they wait", async () => {
    const asked = Promise.withResolvers<void>();
    const answers = Promise.withResolvers<void>();
    const storage = createStorage({ type: "folder", path: host.channelFolder });

    dashboard = createDashboard(host, {
      store: {
        ...storage,
        open: async () => {
          asked.resolve();
          await answers.promise;

          return storage.open();
        },
      },
    });
    await dashboard.createAccount();
    host.publish("1.0.1");

    const ada = await dashboard.createPerson("admin", "ada");
    const read = dashboard.read();

    await asked.promise;

    const answer = ada.send("DELETE", "/api/channels/clock/live");

    // The change now waits for the read, and it was allowed when it came.
    await Bun.sleep(50);
    await changeRole("ada", "member");
    answers.resolve();
    await read;
    expect((await answer).status).toBe(403);
    expect(readCurrent()).toMatchObject({ version: "1.0.1" });
  });

  test("writes nothing outside its folder for a name that someone put in the storage", async () => {
    const revision = host.publish("1.0.1");
    const planted = `quilm-planted-${crypto.randomUUID()}`;
    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        open: async () => {
          const { paths, read } = await storage.open();
          const path = `${revision}/../../${planted}`;

          return { paths: [...paths, path], read: async (name) => (name === path ? new Uint8Array(1) : read(name)) };
        },
      },
    );

    expect(String(await channel.makeLive(revision, ACTOR, allow).catch((error: unknown) => error))).toContain(planted);
    expect(existsSync(join(tmpdir(), planted))).toBe(false);
  });

  test("keeps the live version when a file disappears from the storage", async () => {
    const first = host.publish("1.0.1");
    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        open: async () => {
          const { paths, read } = await storage.open();

          return { paths, read: async (name) => (name === `${first}/parts/Hand.qml` ? null : read(name)) };
        },
      },
    );

    host.publish("1.0.2");
    expect(String(await channel.makeLive(first, ACTOR, allow).catch((error: unknown) => error))).toContain(
      "parts/Hand.qml disappeared",
    );
    expect(readCurrent()).toMatchObject({ version: "1.0.2" });
  });

  test.each(["0123456789abcdef", "../../secret", "current", ""])(
    "refuses an unknown revision (%s)",
    async (revision) => {
      host.publish("1.0.1");
      expect((await makeLive(revision)).status).toBe(404);
      expect(readCurrent()).toMatchObject({ version: "1.0.1" });
    },
  );
});

describe("a signed version", () => {
  const createKey = () => generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();

  const publishSigned = (version: string) => host.publish(version, FILES, [createKey()]);

  test("is known by its signed file, and an upload never has one", async () => {
    publishSigned("1.0.1");
    expect(await (await dashboard.upload("1.0.2")).json()).toMatchObject({ version: "1.0.2", isSigned: false });
    expect((await dashboard.read()).versions).toMatchObject([
      { version: "1.0.2", isSigned: false },
      { version: "1.0.1", isSigned: true },
    ]);
  });

  test("is there once when a copied record names its files", async () => {
    const revision = publishSigned("1.0.1");
    const other = host.publish("1.0.2", { "Root.qml": "import QtQuick 2.15\nText {}\n" }, []);

    copyFileSync(join(host.channelFolder, `${revision}.json`), join(host.channelFolder, `${other}.json`));
    expect(await dashboard.read()).toMatchObject({ versions: [{ version: "1.0.1", revision }], unnamed: 1 });
  });

  test("cannot be live with a record that is too long for a launcher", async () => {
    const revision = publishSigned("1.0.1");
    const record = join(host.channelFolder, `${revision}.json`);

    writeFileSync(record, readFileSync(record, "utf8").trimEnd().padEnd(1025));
    expect((await makeLive(revision)).status).toBe(404);
    expect(await dashboard.read()).toMatchObject({ versions: [], unnamed: 1 });
  });

  test("keeps its number when its record is gone", async () => {
    const revision = publishSigned("1.0.1");

    rmSync(join(host.channelFolder, `${revision}.json`));
    expect(await dashboard.read()).toMatchObject({ versions: [], unnamed: 1, hasSigned: true });
    expect((await dashboard.upload("1.0.2", FILES)).status).toBe(409);
    expect(host.list()).not.toContain(`${revision}.json`);
  });

  test("becomes live only when the host serves its signed files", async () => {
    const other = createHost();

    try {
      const first = publishSigned("1.0.1");
      const names = [`${first}.signed.json`, `${first}.parts.json`];

      host.publish("1.0.2");
      other.publish("1.0.1", FILES);

      const behind = await createSignedIn(other.address);
      const send = () => behind.send("PUT", "/api/channels/clock/live", { revision: first });

      for (const name of names) {
        const answer = await send();

        expect(answer.status).toBe(409);
        expect(((await answer.json()) as { details: string[] }).details.join()).toContain(name);
        expect(readCurrent()).toMatchObject({ version: "1.0.2" });
        copyFileSync(join(host.channelFolder, name), join(other.channelFolder, name));
      }

      expect((await send()).status).toBe(200);
      expect(readCurrent()).toMatchObject({ version: "1.0.1" });
    } finally {
      await other.close();
    }
  });
});

describe("turn off", () => {
  test("removes only current.json", async () => {
    const revision = host.publish("1.0.1");

    expect((await dashboard.send("DELETE", "/api/channels/clock/live")).status).toBe(204);
    expect(host.list()).toEqual([revision, `${revision}.json`]);
    expect(await dashboard.read()).toMatchObject({ live: null, served: { status: "same" } });
    expect((await dashboard.send("DELETE", "/api/channels/clock/live")).status).toBe(409);
    expect((await makeLive(revision)).status).toBe(200);
    expect((await dashboard.read()).live?.version).toBe("1.0.1");
  });
});

describe("upload", () => {
  test("stores the same version as the publisher, and does not make it live", async () => {
    const answer = (await (await dashboard.upload("1.0.1")).json()) as { revision: string };

    expect(existsSync(join(host.channelFolder, "current.json"))).toBe(false);
    expect(readFileSync(join(host.channelFolder, answer.revision, "parts/hand.png"))).toEqual(
      Buffer.from(createFiles("1.0.1")["parts/hand.png"]),
    );
    expect(await dashboard.read()).toMatchObject({
      live: null,
      versions: [{ version: "1.0.1" }],
      activity: [{ action: "uploaded" }],
    });
    expect(host.publish("1.0.1")).toBe(answer.revision);
  });

  test("sends the parts that the storage does not have", async () => {
    const storage = createStorage({ type: "folder", path: host.channelFolder });
    const written: string[] = [];
    const counting = createDashboard(host, {
      store: {
        ...storage,
        write: async (files, ...change) => {
          written.push(...files.map(({ path }) => path).filter((path) => path.startsWith("parts/")));
          await storage.write(files, ...change);
        },
      },
    });
    const files = { "Root.qml": "import QtQuick 2.15\nHand {}\n", "Hand.qml": "import QtQuick 2.15\nItem {}\n" };

    await counting.createAccount();
    expect((await counting.upload("1.0.1", files)).status).toBe(200);

    const first = written.splice(0);

    expect(first.length).toBeGreaterThan(1);
    expect((await counting.upload("1.0.2", { ...files, "Hand.qml": "import QtQuick 2.15\nText {}\n" })).status).toBe(
      200,
    );
    expect(written).toHaveLength(1);
    expect(first).not.toContain(written[0]);
  });

  test("accepts one file", async () => {
    expect((await dashboard.upload("1.0.1", { "Root.qml": "import QtQuick 2.15\nItem {}\n" })).status).toBe(200);
  });

  test("refuses the same files again", async () => {
    await dashboard.upload("1.0.1");
    expect((await dashboard.upload("1.0.2", createFiles("1.0.1"))).status).toBe(409);
  });

  test("completes an upload that stopped halfway", async () => {
    const { revision } = await readJson<{ revision: string }>(dashboard.upload("1.0.1"));

    rmSync(join(host.channelFolder, `${revision}.json`));
    rmSync(join(host.channelFolder, revision, "parts"), { recursive: true });
    expect((await dashboard.upload("1.0.1")).status).toBe(200);
    expect(existsSync(join(host.channelFolder, revision, "parts/Hand.qml"))).toBe(true);
    expect((await dashboard.read()).versions).toMatchObject([{ version: "1.0.1" }]);
  });

  test("stores nothing for a person who loses the role while the files arrive", async () => {
    const storage = { type: "folder", path: host.channelFolder } as const;
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage },
      openDatabase(":memory:"),
      tellNobody,
    );
    const files = [{ path: "Root.qml", bytes: Buffer.from("import QtQuick 2.15\nItem {}\n") }];
    const refuse = async () => {
      throw new Error("Your role does not allow this.");
    };

    expect(String(await channel.upload("1.0.1", files, ACTOR, refuse).catch((error: unknown) => error))).toContain(
      "role",
    );
    expect(existsSync(host.channelFolder)).toBe(false);
  });

  test("refuses one of two uploads of the same files at the same time", async () => {
    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        write: async (...change) => {
          await Bun.sleep(20);
          await storage.write(...change);
        },
      },
    );
    const files = Object.entries(createFiles("1.0.1")).map(([path, content]) => ({
      path,
      bytes: Buffer.from(content),
    }));
    const answers = await Promise.allSettled(
      ["2.0.0", "3.0.0"].map((version) => channel.upload(version, files, ACTOR, allow)),
    );

    expect(answers.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await channel.read()).versions).toHaveLength(1);
  });

  test.each([
    "../Root.qml",
    "parts/../../Root.qml",
    "/etc/passwd",
    "C:\\x.qml",
    "parts\\Hand.qml",
    ".env",
    "_private.qml",
    "a b.qml",
    "",
  ])("refuses the path %p", async (path) => {
    expect((await dashboard.upload("1.0.1", { ...createFiles("1.0.1"), [path]: "text" })).status).toBe(422);
    expect(existsSync(host.channelFolder)).toBe(false);
  });

  test.each(["1.0", "1.0.x", "1.0.1\n", ""])("refuses the version %p", async (version) => {
    expect((await dashboard.upload(version)).status).toBe(422);
  });

  test("needs the entry of the app", async () => {
    const answer = await dashboard.upload("1.0.1", { "Other.qml": "import QtQuick 2.15\nItem {}\n" });

    expect(answer.status).toBe(422);
    expect(((await answer.json()) as { message: string }).message).toContain("Root.qml");
  });
});

describe("a report", () => {
  const report = { id: ID, api: 1, version: "1.0.1", outcome: "opened" };

  const send = (body: unknown, path = "/reports/clock/") => dashboard.send("POST", path, body, {});

  beforeEach(() => dashboard.cookies.clear());

  const list = () => dashboard.database.select().from(reports).orderBy(reports.version, reports.outcome).all();

  test("counts without an account", async () => {
    for (const body of [report, report, { ...report, outcome: "failed" }]) expect((await send(body)).status).toBe(204);

    const common = { channel: "clock", day: getDay(new Date()), version: "1.0.1" };

    expect(list()).toEqual([
      { ...common, outcome: "failed", devices: 1, isTold: false },
      { ...common, outcome: "opened", devices: 2, isTold: false },
    ]);
  });

  test.each([
    ["another app", { ...report, id: "org.example.other" }, 404],
    ["another protocol", { ...report, api: 2 }, 422],
    ["a wrong version", { ...report, version: "1.0.1'; DROP TABLE reports" }, 422],
    ["a wrong outcome", { ...report, outcome: "maybe" }, 422],
    ["a large body", { ...report, more: "a".repeat(5000) }, 413],
    ["nothing", {}, 422],
  ])("of %s does not count", async (_, body, status) => {
    expect((await send(body)).status).toBe(status);
    expect(list()).toEqual([]);
  });

  test("for an unknown channel does not count", async () => {
    expect((await send(report, "/reports/other/")).status).toBe(404);
  });

  test("with an invented version cannot fill the disk", async () => {
    for (let patch = 0; patch < 250; patch++) await send({ ...report, version: `9.9.${patch}` });
    expect(list()).toHaveLength(200);
    await send({ ...report, version: "9.9.0" });
    expect(list().find(({ version }) => version === "9.9.0")?.devices).toBe(2);
  });

  test("of a version that the channel has counts also after many invented ones", async () => {
    const sleep = spyOn(Bun, "sleep").mockResolvedValue();

    try {
      for (let patch = 0; patch < 250; patch++) await send({ ...report, version: `9.9.${patch}` });
      host.publish("1.0.1");
      await send(report);
      await send(report);
      while (!list().some(({ version, devices }) => version === "1.0.1" && devices === 2)) await setImmediate();
    } finally {
      sleep.mockRestore();
    }
  });

  describe("that comes before the next look", () => {
    const told: (string | null)[] = [];
    let inTransaction: boolean[] = [];
    let sleep: ReturnType<typeof spyOn<typeof Bun, "sleep">>;

    const open = () => {
      const database = openDatabase(":memory:");

      return openChannel(
        {
          name: "clock",
          organization: "acme",
          id: ID,
          address: host.address,
          storage: { type: "folder", path: host.channelFolder },
        },
        database,
        (_, { version }) => {
          told.push(version);
          // eslint-disable-next-line local/no-raw-sql -- It reads a state and runs no SQL.
          inTransaction.push(database.$client.inTransaction);
        },
      );
    };

    beforeEach(() => {
      told.length = 0;
      inTransaction = [];
      sleep = spyOn(Bun, "sleep").mockResolvedValue();
    });

    afterEach(() => sleep.mockRestore());

    test("is news after it", async () => {
      const channel = open();

      await channel.report("9.9.9", "failed");
      host.publish("1.0.1");
      await channel.report("1.0.1", "failed");
      expect(told).toEqual(["1.0.1"]);
      // The note that it is told goes into the database together with the message.
      expect(inTransaction).toEqual([true]);

      const wait = sleep.mock.calls[1]?.[0];

      expect(wait).toBeGreaterThan(50_000);
      expect(wait).toBeLessThanOrEqual(60_000);
    });

    test("does not wait behind too many others", async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const channel = open();

      sleep.mockReturnValue(promise);

      const waiting = Array.from({ length: 1000 }, (_, patch) => channel.report(`9.9.${patch}`, "failed"));

      await channel.report("9.8.9", "failed");
      resolve();
      await Promise.all(waiting);
      expect(told).toEqual([]);
    });

    test("does not wait behind many reports of the same version", async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const channel = open();

      sleep.mockReturnValue(promise);

      const waiting = Array.from({ length: 1000 }, () => channel.report("9.9.9", "failed"));

      host.publish("1.0.1");
      waiting.push(channel.report("1.0.1", "failed"), channel.report("1.0.1", "failed"));
      resolve();
      await Promise.all(waiting);
      expect(told).toEqual(["1.0.1"]);
    });

    test("counts for the day on which its report came", async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const channel = open();

      sleep.mockReturnValue(promise);
      host.publish("1.0.1");
      setSystemTime(new Date("2026-03-01T23:59:50Z"));
      try {
        const waiting = channel.report("1.0.1", "failed");

        setSystemTime(new Date("2026-03-02T00:00:10Z"));
        resolve();
        await waiting;
        expect(told).toEqual(["1.0.1"]);
        await channel.report("1.0.1", "failed");
        expect(told).toEqual(["1.0.1", "1.0.1"]);
      } finally {
        setSystemTime();
      }
    });
  });

  test("with an invented version makes the dashboard read the storage once a minute at most", async () => {
    host.publish("1.0.1");

    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    let opened = 0;
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        open: () => {
          opened++;

          return storage.open();
        },
      },
    );

    await Promise.all(Array.from({ length: 20 }, (_, patch) => channel.report(`9.9.${patch}`, "failed")));
    await channel.report("1.0.1", "failed");
    expect(opened).toBe(1);
  });
});

describe("the icon of a channel", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

  const readIcon = () => dashboard.owner.send("GET", "/api/channels/clock/icon");

  test("is the one that the manifest of the live version names", async () => {
    host.publish("1.0.1", {
      ...createFiles("1.0.1"),
      "manifest.json": JSON.stringify({ icon: "./images/clock.svg" }),
      "images/clock.svg": SVG,
      "icon.png": PNG,
    });

    const answer = await readIcon();

    expect(answer.headers.get("content-type")).toBe("image/svg+xml");
    expect(answer.headers.get("content-security-policy")).toContain("sandbox");
    expect(answer.headers.get("cache-control")).toBe("private, max-age=300");
    expect(await answer.text()).toBe(SVG);
  });

  test("is a file with the usual name without a manifest, also while updates are off", async () => {
    host.publish("1.0.1", { ...createFiles("1.0.1"), "manifest.json": "{", "images/icon.png": PNG });
    rmSync(join(host.channelFolder, "current.json"));

    const answer = await readIcon();

    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(await answer.bytes()).toEqual(PNG);
  });

  test("is the file next to current.json when there is one", async () => {
    host.publish("1.0.1", { ...createFiles("1.0.1"), "icon.png": PNG });
    writeFileSync(join(host.channelFolder, "icon.svg"), SVG);
    expect(await (await readIcon()).text()).toBe(SVG);
  });

  test("is nothing for an app without one, and a manifest cannot name another file", async () => {
    expect((await readIcon()).status).toBe(204);
    host.publish("1.0.1", { ...createFiles("1.0.1"), "manifest.json": JSON.stringify({ icon: "../current.json" }) });
    expect((await readIcon()).status).toBe(204);
  });

  test("is nothing when the file is larger than a picture for a list", async () => {
    host.publish("1.0.1", { ...createFiles("1.0.1"), "icon.png": new Uint8Array(1024 * 1024 + 1) });
    expect((await readIcon()).status).toBe(204);
  });

  test("never makes the server read a file without a limit", async () => {
    const config = { type: "folder", path: host.channelFolder } as const;
    const storage = createStorage(config);
    const read: [string, number][] = [];
    const channel = openChannel(
      { name: "clock", organization: "acme", id: ID, address: host.address, storage: config },
      openDatabase(":memory:"),
      tellNobody,
      {
        ...storage,
        open: async () => {
          const snapshot = await storage.open();

          return {
            ...snapshot,
            read: async (path, most = Number.POSITIVE_INFINITY) => {
              read.push([path, most]);

              return snapshot.read(path, most);
            },
          };
        },
      },
    );
    const revision = host.publish("1.0.1", { ...createFiles("1.0.1"), "manifest.json": "{}", "icon.png": PNG });

    await channel.read();
    expect((await channel.readIcon())?.path).toBe(`${revision}/icon.png`);
    expect(new Set(read.map(([path]) => path))).toEqual(
      new Set(["current.json", `${revision}.json`, `${revision}/manifest.json`, `${revision}/icon.png`]),
    );
    expect(read.filter(([, most]) => most > 1024 * 1024)).toEqual([]);
  });

  test("is only for the people of the organization", async () => {
    expect((await dashboard.openBrowser().send("GET", "/api/channels/clock/icon")).status).toBe(401);
  });
});
