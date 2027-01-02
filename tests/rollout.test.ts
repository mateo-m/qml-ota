import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";

import { type Update, checkChannel, createKeyPair, publishUpdate } from "../src/index.js";
import { openLocalChannel } from "../src/local.js";
import { manageChannel } from "../src/manage.js";
import { createStorage } from "../src/storage.js";

const ID = "org.example.clock";

const CODE = "ACDE3467";

const OTHER_CHANNEL = "https://apps.example.org/clock-beta/";

type Release = { version: string; revision: string };

/** The functions of the launcher, which read what the publisher writes. */
const launcher = runInThisContext(
  `(() => {
    ${readFileSync(join(import.meta.dir, "../qml/release.js"), "utf8").replace(".pragma library", "")}
    return { parse, parseDevice, getGroup, createCode, CODE_LETTERS };
  })()`,
) as {
  parse: (text: string, id: string, code: string) => Release[] | null;
  parseDevice: (text: string, id: string, code: string) => Release | { channel: string } | null;
  getGroup: (code: string, revision: string) => number;
  createCode: () => string;
  CODE_LETTERS: string;
};

let folder: string;

let channelFolder: string;

const readText = (name: string) => readFileSync(join(channelFolder, name), "utf8");

const publish = (version: string, share?: number, changes: Partial<Update> = {}) => {
  const source = join(folder, version);

  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "Root.qml"), `import QtQuick 2.15\nItem { objectName: "${version}" }\n`);

  return publishUpdate({ id: ID, version, entry: "Root.qml", source, channelFolder, share, ...changes });
};

/** What a launcher with a code in this group opens first, and then. */
const findVersions = (group: "first" | "last") => {
  const { rollout } = JSON.parse(readText("current.json")) as { rollout?: Release };
  const codes = Array.from({ length: 2000 }, launcher.createCode);
  const getPlace = (code: string) => launcher.getGroup(code, rollout?.revision ?? "");
  const code = codes.find((code) => (group === "first" ? getPlace(code) === 0 : getPlace(code) === 99));

  return launcher.parse(readText("current.json"), ID, code ?? "")?.map(({ version }) => version);
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "quilm-rollout-test-"));
  channelFolder = join(folder, "site", "clock");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const run = (...args: string[]) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync([
    ...["bun", join(import.meta.dir, "../src/cli.ts"), ...args],
    ...["--channel", channelFolder],
  ]);

  return { exitCode, text: (stdout.toString() + stderr.toString()).trim() };
};

describe("a rollout in a folder", () => {
  test("gives the version to a part of the devices, and leaves the live one for the others", () => {
    const first = publish("1.0.1");
    const { live, revision } = publish("1.0.2", 10);

    expect(live).toEqual({ version: "1.0.1", revision: first.revision });
    expect(JSON.parse(readText("current.json"))).toEqual({
      ...{ id: ID, api: 1, version: "1.0.1", revision: first.revision },
      rollout: { version: "1.0.2", revision, share: 10 },
    });
    expect(findVersions("first")).toEqual(["1.0.2", "1.0.1"]);
    expect(findVersions("last")).toEqual(["1.0.1"]);
  });

  test("works without a live version, and then no launcher gets anything outside the share", () => {
    expect(publish("1.0.1", 10).live).toBeNull();
    expect(JSON.parse(readText("current.json"))).toMatchObject({ version: "0.0.0", revision: "0000000000000000" });
    expect(findVersions("first")).toEqual(["1.0.1"]);
    expect(findVersions("last")).toEqual([]);
  });

  test("ends with the next update for all devices", () => {
    publish("1.0.1", 10);
    publish("1.0.2");
    expect(JSON.parse(readText("current.json"))).not.toHaveProperty("rollout");
  });

  test("with a share of 0, writes the version and leaves current.json as it is", () => {
    const { revision } = publish("1.0.1", 0);

    expect(existsSync(join(channelFolder, "current.json"))).toBe(false);
    expect(JSON.parse(readText(`${revision}.json`))).toMatchObject({ version: "1.0.1" });
    publish("1.0.2", 10);

    const before = readText("current.json");

    expect(publish("1.0.3", 0).live).toBeNull();
    expect(readText("current.json")).toBe(before);
  });

  test.each([-1, 1.5, 101, Number.NaN])("refuses a share of %p and writes nothing", (share) => {
    expect(() => publish("1.0.1", share)).toThrow("The share must be a whole number from 1 to 100.");
    expect(existsSync(channelFolder)).toBe(false);
  });

  test("refuses the files that are live, and the revision that stands for no version", () => {
    publish("1.0.1");
    expect(() => publish("1.0.1", 10)).toThrow("All devices already get these files as version 1.0.1.");
    expect(() =>
      publishUpdate({
        ...{ id: ID, version: "1.0.2", entry: "Root.qml", source: join(folder, "1.0.1"), channelFolder },
        revision: "0000000000000000",
      }),
    ).toThrow("No update can have the revision 0000000000000000");
  });
});

describe("files that devices get under another version number", () => {
  const { privateKey } = createKeyPair();

  const readAll = () =>
    new Map([...new Bun.Glob("**/*").scanSync(channelFolder)].sort().map((path) => [path, readText(path)]));

  const again = (share: number, changes: Partial<Update> = {}) =>
    publish("1.0.1", share, { version: "1.0.9", privateKeys: [privateKey], ...changes });

  const expectRefused = (share: number) => {
    const before = readAll();

    expect(() => again(share)).toThrow("Devices get these files as version 1.0.1.");
    expect(readAll()).toEqual(before);
  };

  test("stay as they are while they are live", () => {
    publish("1.0.1", 100, { privateKeys: [privateKey] });
    expectRefused(0);
    expect(again(0, { revision: "0123456789abcdef" }).revision).toBe("0123456789abcdef");
    expect(again(100).live?.version).toBe("1.0.9");
  });

  test("stay as they are during their rollout", () => {
    publish("1.0.1", 10, { privateKeys: [privateKey] });
    expectRefused(0);
    again(20);
    expect(JSON.parse(readText("current.json"))).toMatchObject({ rollout: { version: "1.0.9", share: 20 } });
  });

  test("stay as they are while a test device has them", () => {
    const { revision } = publish("1.0.1", 0, { privateKeys: [privateKey] });

    openLocalChannel(channelFolder).assign(CODE, { revision });
    for (const share of [0, 10, 100]) expectRefused(share);
    openLocalChannel(channelFolder).remove(CODE);
    expect(again(0).revision).toBe(revision);
  });
});

describe("quilm rollout", () => {
  test("changes the share, finishes and stops", () => {
    publish("1.0.1");

    const { revision } = publish("1.0.2", 10);

    expect(run("rollout").text).toBe(
      `10% of the devices get version 1.0.2 (${revision}). The others get version 1.0.1.`,
    );
    expect(run("rollout", "--share", "50").text).toStartWith("50% of the devices get version 1.0.2");
    expect(JSON.parse(readText("current.json"))).toMatchObject({ version: "1.0.1", rollout: { share: 50 } });
    expect(run("rollout", "--share", "100").text).toBe("All devices get version 1.0.2.");
    expect(readText("current.json")).toBe(readText(`${revision}.json`));
    publish("1.0.3", 10);
    expect(run("rollout", "--share", "0").text).toBe("All devices get version 1.0.2.");
    expect(readText("current.json")).toBe(readText(`${revision}.json`));
    expect(run("rollout", "--share", "20")).toEqual({ exitCode: 1, text: "This channel has no rollout." });
  });

  test("goes back and stops, however many versions and test devices the channel has", () => {
    const older = publish("1.0.1").revision;
    const codes = Array.from({ length: 100 }, launcher.createCode);
    const devices = Object.fromEntries(codes.map((code) => [code, { channel: OTHER_CHANNEL }]));

    writeFileSync(join(channelFolder, "devices.json"), JSON.stringify({ id: ID, api: 1, devices }));
    for (let patch = 0; patch < 100; patch++) {
      const revision = patch.toString(16).padStart(24, "0");

      writeFileSync(
        join(channelFolder, `${revision}.json`),
        JSON.stringify({ id: ID, api: 1, version: `0.9.${patch}`, revision }),
      );
    }
    publish("1.0.2");
    publish("1.0.3", 10);
    expect(run("rollout", "--share", "0")).toEqual({ exitCode: 0, text: "All devices get version 1.0.2." });

    const args = ["--id", ID, "--version", "1.0.1", "--entry", "Root.qml", "--source", join(folder, "1.0.1")];

    expect(run("publish", ...args).exitCode).toBe(0);
    expect(JSON.parse(readText("current.json"))).toEqual({ id: ID, api: 1, version: "1.0.1", revision: older });
  });

  test("without a live version, stops by removing current.json, and says so", () => {
    publish("1.0.1", 10);
    expect(run("rollout", "--share", "0").text).toBe(
      "All devices get the installed version.\nDelete current.json on the host too.",
    );
    expect(existsSync(join(channelFolder, "current.json"))).toBe(false);
  });

  test.each(["a", "-1", "101", "1.5", "", "1e1"])("refuses the share %p", (share) => {
    publish("1.0.1", 10);

    const before = readText("current.json");

    expect(run("rollout", `--share=${share}`)).toEqual({
      exitCode: 1,
      text: "Give --share of quilm rollout a whole number from 0 to 100",
    });
    expect(readText("current.json")).toBe(before);
  });

  test("starts with quilm publish, which warns when the other devices have no version", () => {
    publish("1.0.1");
    rmSync(join(channelFolder, "current.json"));

    const args = [
      "publish",
      "--id",
      ID,
      "--version",
      "1.0.1",
      "--entry",
      "Root.qml",
      "--source",
      join(folder, "1.0.1"),
    ];
    const { text } = run(...args, "--share", "10");

    expect(text).toContain("has no live version, so the other devices open the installed version");
    expect(run("rollout").text).toContain("10% of the devices get version 1.0.1");
  });
});

describe("quilm device", () => {
  test("assigns, lists and removes a code", () => {
    const { revision } = publish("1.0.1", 0);

    expect(run("device").text).toBe("There are no test devices.");
    expect(run("device", "acde 3467", "--revision", revision).text).toBe(`${CODE} 1.0.1 ${revision}`);
    expect(launcher.parseDevice(readText("devices.json"), ID, CODE)).toEqual({ version: "1.0.1", revision });
    expect(run("device", CODE, "--address", OTHER_CHANNEL).text).toBe(`${CODE} ${OTHER_CHANNEL}`);
    expect(launcher.parseDevice(readText("devices.json"), ID, CODE)).toEqual({ channel: OTHER_CHANNEL });
    expect(run("device", CODE, "--remove").text).toBe("There are no test devices.");
    expect(launcher.parseDevice(readText("devices.json"), ID, CODE)).toBeNull();
  });

  test.each([
    ["a code with a letter that looks like another", ["ACDE3460", "--remove"], "This is not a device code: ACDE3460"],
    ["a code that is not there", [CODE, "--remove"], `${CODE} is not a test device of this channel.`],
    ["a version that is not there", [CODE, "--revision", "0123456789abcdef"], "There is no version 0123456789abcdef"],
    ["a path as the version", [CODE, "--revision", "../other"], "There is no version ../other"],
    [
      "the version of another channel",
      [CODE, "--revision", "../beta/0123456789abcdef"],
      "There is no version ../beta/",
    ],
    ["a record of another version", [CODE, "--revision", "fedcba9876543210"], "There is no version fedcba9876543210"],
    ["an address that no launcher accepts", [CODE, "--address", "http://example.com/a/"], "No launcher accepts this"],
    ["a code alone", [CODE], "Usage:"],
    ["a version without a code", ["--revision", "0123456789abcdef"], "Usage:"],
    ["two targets", [CODE, "--revision", "0123456789abcdef", "--remove"], "Usage:"],
    ["two codes", [CODE, CODE, "--remove"], "Usage:"],
  ])("refuses %s", (_, args, message) => {
    publish("1.0.1", 0, { channelFolder: join(channelFolder, "../beta"), revision: "0123456789abcdef" });

    const { revision } = publish("1.0.1");

    cpSync(join(channelFolder, `${revision}.json`), join(channelFolder, "fedcba9876543210.json"));

    const { exitCode, text } = run("device", ...args);

    expect(exitCode).toBe(1);
    expect(text).toStartWith(message);
    expect(existsSync(join(channelFolder, "devices.json"))).toBe(false);
  });

  test("says what to do in an empty folder", () => {
    expect(run("device").text).toContain("Run quilm publish first");
  });

  test("replaces a damaged list, which no launcher reads", () => {
    const { revision } = publish("1.0.1");

    writeFileSync(join(channelFolder, "devices.json"), "{");
    expect(run("device", CODE, "--revision", revision).text).toBe(`${CODE} 1.0.1 ${revision}`);
  });
});

describe("a channel with its host", () => {
  let server: Bun.Server<undefined>;

  let asked: string[];

  beforeEach(() => {
    asked = [];
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async ({ url }) => {
        const path = new URL(url).pathname;
        const file = Bun.file(join(folder, "site", path));

        asked.push(path);

        return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
      },
    });
  });

  afterEach(() => server.stop(true));

  const open = () => {
    const storage = { type: "folder", path: channelFolder } as const;

    return manageChannel({ name: "clock", id: ID, address: `${server.url.origin}/clock/`, storage });
  };

  const read = async () => {
    const { live, rollout, served, devices } = await open().read(() => null);

    return { live: live?.version, rollout: rollout && [rollout.version, rollout.share], served, devices };
  };

  test("starts, changes, finishes and stops a rollout", async () => {
    const channel = open();

    publish("1.0.1");

    const { revision } = publish("1.0.2", 0);

    await channel.makeLive(revision, 10);
    expect(await read()).toMatchObject({ live: "1.0.1", rollout: ["1.0.2", 10], served: { status: "same" } });
    expect(asked).toContain(`/clock/${revision}/Root.qml`);

    for (const share of [50, 100]) {
      asked = [];
      await channel.makeLive(revision, share);
      expect(asked).toContain(`/clock/${revision}/Root.qml`);
    }
    expect(await read()).toMatchObject({ live: "1.0.2", rollout: null });
    await expect(channel.stopRollout()).rejects.toThrow("This channel has no rollout.");

    const third = publish("1.0.3", 20).revision;

    await channel.stopRollout();
    expect(await read()).toMatchObject({ live: "1.0.2", rollout: null });
    await expect(channel.makeLive(third, 0)).rejects.toThrow("The share must be");
  });

  test("does not give a rollout to more devices when the host does not serve it", async () => {
    publish("1.0.1");

    const { revision } = publish("1.0.2", 10);

    server.reload({ fetch: () => new Response("", { status: 404 }) });
    for (const share of [11, 100])
      await expect(open().makeLive(revision, share)).rejects.toThrow("The host does not serve all files");
    expect(JSON.parse(readText("current.json"))).toMatchObject({ version: "1.0.1", rollout: { share: 10 } });
    // No device gets the files because of a lower share.
    await open().makeLive(revision, 5);
    expect(JSON.parse(readText("current.json"))).toMatchObject({ rollout: { share: 5 } });
  });

  test("turns off a rollout without a live version, with both ways", async () => {
    publish("1.0.1", 10);
    await open().stopRollout();
    expect(existsSync(join(channelFolder, "current.json"))).toBe(false);
    publish("1.0.1", 10);
    await open().turnOff();
    expect(existsSync(join(channelFolder, "current.json"))).toBe(false);
  });

  test("sees that the host still has another share", async () => {
    publish("1.0.1");
    publish("1.0.2", 10);

    const old = readText("current.json");

    run("rollout", "--share", "20");

    const fresh = readText("current.json");
    const channel = manageChannel(
      { name: "clock", id: ID, address: `${server.url.origin}/clock/`, storage: { type: "folder", path: folder } },
      {
        ...createStorage({ type: "folder", path: channelFolder }),
        open: async () => ({
          paths: [],
          read: async (path) => (path === "current.json" ? Buffer.from(fresh) : null),
        }),
      },
    );

    writeFileSync(join(channelFolder, "current.json"), old);
    expect((await channel.read(() => null)).served).toMatchObject({
      status: "behind",
      version: "1.0.1",
      rollout: { version: "1.0.2", share: 10 },
    });
  });

  test("does not give a share when someone else changed it during the check", async () => {
    publish("1.0.1");

    const { revision } = publish("1.0.2", 0);
    const other = readText(`${publish("1.0.3", 0).revision}.json`);

    server.reload({
      fetch: ({ url }) => {
        writeFileSync(join(channelFolder, "current.json"), other);

        return new Response(Bun.file(join(folder, "site", new URL(url).pathname)));
      },
    });
    await expect(open().makeLive(revision, 10)).rejects.toThrow("The live version changed during the check");
    expect(JSON.parse(readText("current.json"))).toMatchObject({ version: "1.0.3" });
  });

  test("assigns and removes a test device", async () => {
    const { revision } = publish("1.0.1", 0);
    const channel = open();

    await channel.assignDevice("acde-3467", { revision });
    await channel.assignDevice("YYYY9999", { channel: OTHER_CHANNEL });
    expect((await read()).devices).toEqual([
      { code: CODE, version: "1.0.1", revision },
      { code: "YYYY9999", channel: OTHER_CHANNEL },
    ]);
    await channel.removeDevice(CODE);
    expect((await read()).devices).toEqual([{ code: "YYYY9999", channel: OTHER_CHANNEL }]);
  });

  test("does not assign a version that the host does not serve", async () => {
    const { revision } = publish("1.0.1", 0);

    server.reload({ fetch: () => new Response("", { status: 404 }) });
    await expect(open().assignDevice(CODE, { revision })).rejects.toThrow("The host does not serve all files");
    expect(existsSync(join(channelFolder, "devices.json"))).toBe(false);
  });

  test("has at most 100 test devices, and each of them can still change", async () => {
    const codes = Array.from({ length: 101 }, launcher.createCode);
    const devices = Object.fromEntries(codes.slice(0, 100).map((code) => [code, { channel: OTHER_CHANNEL }]));

    publish("1.0.1");
    writeFileSync(join(channelFolder, "devices.json"), JSON.stringify({ id: ID, api: 1, devices }));
    await expect(open().assignDevice(codes[100] ?? "", { channel: OTHER_CHANNEL })).rejects.toThrow(
      "A channel can have 100 test devices. Remove one first.",
    );
    await open().assignDevice(codes[0] ?? "", { channel: OTHER_CHANNEL });
  });

  test("does not write a list that is too long for a launcher", async () => {
    const channel = `https://apps.example.org/${"a".repeat(40_000)}/`;

    publish("1.0.1");
    await open().assignDevice(CODE, { channel });
    await expect(open().assignDevice("YYYY9999", { channel })).rejects.toThrow("too long for a launcher");
  });

  test("checks the version of the rollout, or the one that the caller names", async () => {
    const first = publish("1.0.1").revision;
    const second = publish("1.0.2", 10).revision;
    const third = publish("1.0.3", 0).revision;
    const check = (revision?: string) =>
      checkChannel({ channelFolder, channel: `${server.url.origin}/clock/`, revision });

    expect(await check()).toEqual({ revision: second, isCurrent: true });
    expect(await check(first)).toEqual({ revision: first, isCurrent: true });
    expect(await check(third)).toEqual({ revision: third, isCurrent: false });
    rmSync(join(channelFolder, "current.json"));
    expect(await check(third)).toEqual({ revision: third, isCurrent: false });
    await expect(check()).rejects.toThrow("There is no current.json");

    publish("1.0.1", 0, { channelFolder: join(channelFolder, "../beta") });
    for (const wrong of [`../beta/${first}`, "0123456789abcdef", ""])
      await expect(check(wrong)).rejects.toThrow(/^There is no (version|current.json)/);
  });
});

test("the publisher and the launcher know the same letters of a code", () => {
  const source = readFileSync(join(import.meta.dir, "../src/devices.ts"), "utf8");

  expect(source).toContain(`const CODE = /^[${launcher.CODE_LETTERS}]{${launcher.createCode().length}}$/`);
});
