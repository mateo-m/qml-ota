import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MOST_TEXT } from "../qml/signed/format.mjs";
import type { Current } from "../src/current.js";
import type { Devices } from "../src/devices.js";
import { type Device, LIMITS, explainDevice } from "../src/explain.js";
import { createChannels, keys, otherKeys } from "./channels.js";
import { CODE, EXPLAINED } from "./explained.js";

const ID = "org.example.clock";

const LIVE = { version: "1.0.1", revision: "0123456789abcdef" };

const NEXT = { version: "1.1.0", revision: "fedcba9876543210" };

const folder = mkdtempSync(join(tmpdir(), "quilm-"));

const channels = createChannels(folder);

const names = { key: keys.publicKey, otherKey: otherKeys.publicKey };

const requests: string[] = [];

const SILENT = Symbol("the host never answers");

let files: Readonly<Record<string, unknown>> = {};

const startTimeout = AbortSignal.timeout.bind(AbortSignal);

/** Nobody waits for the real limits in a test. */
const limitTo = (milliseconds: number) =>
  spyOn(AbortSignal, "timeout").mockImplementation(() => startTimeout(milliseconds));

/** A number is the status of an error, and everything else is a file. */
const host = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async ({ url }) => {
    const { pathname, search } = new URL(url);
    const file = files[pathname.slice(1)];

    requests.push(pathname + search.replace(/\d+$/, ""));
    if (file === SILENT) return await Promise.withResolvers<Response>().promise;
    if (typeof file === "number") return new Response("Error", { status: file });
    if (file === undefined) return new Response("Not found", { status: 404 });

    return typeof file === "string" ? new Response(file) : Response.json({ id: ID, api: 1, ...file });
  },
});

const address = `${host.url.origin}/clock/`;

const version = (revision: string, channel = "clock") => ({ [`${channel}/${revision}/Root.qml`]: "Item {}" });

afterEach(() => void spyOn(AbortSignal, "timeout").mockRestore());

afterAll(async () => {
  await Promise.all([channels.stop(true), host.stop(true)]);
  rmSync(folder, { recursive: true, force: true });
});

const explain = (
  given: Readonly<Record<string, unknown>>,
  device: Partial<Device> = {},
  stored?: { current: Current; devices?: Devices; differences?: string[] },
) => {
  files = given;

  return explainDevice(
    { id: ID, address },
    { version: "1.0.0", ...device },
    stored && { devices: {}, ...stored, compare: async () => stored.differences ?? [] },
  );
};

const listCodes = ({ causes }: Awaited<ReturnType<typeof explain>>) => causes.map(({ code }) => code);

test.each(EXPLAINED.map((row) => [[row.channel, ...(row.keys ?? [])].join(" "), row.code, row] as const))(
  "%s: %s",
  async (_, code, row) => {
    if (row.limit) limitTo(row.limit);

    const explanation = await explainDevice(
      { id: ID, address: `${channels.url.origin}/${row.channel}/` },
      {
        version: "1.0.0",
        code: CODE,
        publicKeys: (row.keys ?? []).map((name) => names[name]),
        failures: row.failures ?? "",
      },
    );

    expect(explanation.causes[0]?.code).toBe(code);
    expect(explanation.gets?.version).toBe(
      row.isUpdate ? (row.channel === "two-digits" ? "1.0.10" : "1.0.1") : undefined,
    );
  },
);

test("has the time limits of the launcher", () => {
  const launcher = readFileSync(join(import.meta.dir, "../qml/UpdateLoader.qml"), "utf8");

  for (const [name, limit] of Object.entries(LIMITS)) expect(launcher).toContain(`property int ${name}: ${limit}\n`);
});

test("says what the device gets, why, and what is not checked", async () => {
  const explanation = await explain({ "clock/current.json": LIVE, ...version(LIVE.revision) });

  expect(explanation.answer).toBe(
    "This device gets version 1.0.1, because it is the live version, and it is newer than the installed one.",
  );
  expect(explanation.gets).toEqual({ ...LIVE, channel: address });
  expect(explanation.causes).toEqual([
    {
      code: "live",
      kind: "expected",
      reason: "it is the live version, and it is newer than the installed one",
      nextStep: null,
      evidence: "The channel gives version 1.0.1.",
    },
  ]);
  expect(explanation.notChecked).toHaveLength(5);
});

test("says when the answer needs the revision of the installed app", async () => {
  const given = { "clock/current.json": LIVE, ...version(LIVE.revision) };
  const unknown = await explain(given, { version: "1.0.1" });
  const other = await explain(given, { version: "1.0.1", revision: NEXT.revision });

  expect(listCodes(unknown)).toEqual(["not-newer"]);
  expect(unknown.notChecked[0]).toStartWith("The revision. An app that sets it also gets");
  expect(other.gets?.version).toBe("1.0.1");
  expect(other.notChecked).toHaveLength(5);
});

test("sends nothing about the device to the host", async () => {
  requests.length = 0;
  await explain(
    { "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 99 } } },
    { code: CODE, publicKeys: [keys.publicKey], failures: `${NEXT.revision} 1` },
  );

  expect(requests.toSorted()).toEqual([
    `/clock/${LIVE.revision}.signed.json`,
    "/clock/current.json?check=",
    "/clock/devices.json?check=",
    `/clock/${NEXT.revision}.signed.json`,
  ]);
});

describe("a rollout", () => {
  const site = {
    "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 99 } },
    ...version(LIVE.revision),
    ...version(NEXT.revision),
  };

  test("names both numbers for a device inside", async () => {
    const { answer, causes } = await explain(site, { code: CODE });

    expect(answer).toStartWith("This device gets version 1.1.0, because the device is in the part");
    expect(causes[0]?.evidence).toMatch(/below 99\. This device has the number \d+\.$/);
  });

  test("says why a device outside gets the live version", async () => {
    const outside = await explain(
      { ...site, "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 1 } } },
      { code: CODE },
    );

    expect(outside.gets?.version).toBe("1.0.1");
    expect(listCodes(outside)).toEqual(["live", "outside-rollout"]);
  });

  test("says that it does not know the code", async () => {
    expect(listCodes(await explain(site))).toEqual(["live", "no-code"]);
  });

  test("puts a problem with the live version before the part that the device is not in", async () => {
    const publicKeys = ["a".repeat(64)];

    expect(listCodes(await explain(site, { publicKeys })).slice(0, 2)).toEqual(["not-signed", "no-code"]);
    expect(
      listCodes(
        await explain(
          { ...site, "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 1 } } },
          { code: CODE, publicKeys },
        ),
      ).slice(0, 2),
    ).toEqual(["not-signed", "outside-rollout"]);
  });

  test("gives the live version when the newest one has a wrong file", async () => {
    const explanation = await explain({ ...site, [`clock/${NEXT.revision}/Root.qml`]: 403 }, { code: CODE });

    expect(explanation.gets?.version).toBe("1.0.1");
    expect(listCodes(explanation)).toEqual(["live", "file-wrong"]);
    expect(explanation.causes[1]?.evidence).toContain(`/clock/${NEXT.revision}/Root.qml: status 403.`);
  });
});

describe("a slow host", () => {
  const explainSlow = async (given: Readonly<Record<string, unknown>>) => {
    requests.length = 0;
    limitTo(200);

    return explain(given, { code: CODE });
  };

  test("gives nothing without current.json, also to a test device", async () => {
    const explanation = await explainSlow({
      "clock/current.json": SILENT,
      "clock/devices.json": { devices: { [CODE]: NEXT } },
      ...version(NEXT.revision),
    });

    expect(explanation.gets).toBeNull();
    expect(listCodes(explanation)).toEqual(["host-slow"]);
    expect(requests).toEqual(["/clock/current.json?check="]);
  });

  test("gives the live version when only the list of test devices is late", async () => {
    const explanation = await explainSlow({
      "clock/current.json": LIVE,
      "clock/devices.json": SILENT,
      ...version(LIVE.revision),
    });

    expect(explanation.gets?.version).toBe("1.0.1");
    expect(listCodes(explanation)).toEqual(["live", "devices-missing"]);
  });

  test("gives no other version of the same channel", async () => {
    const explanation = await explainSlow({
      "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 99 } },
      ...version(LIVE.revision),
      [`clock/${NEXT.revision}/Root.qml`]: SILENT,
    });

    expect(explanation.gets).toBeNull();
    expect(listCodes(explanation)).toEqual(["host-slow"]);
    expect(requests).not.toContain(`/clock/${LIVE.revision}/Root.qml`);
  });

  test("gives the version of its own channel when the other one is slow", async () => {
    const explanation = await explainSlow({
      "clock/current.json": LIVE,
      "clock/devices.json": { devices: { [CODE]: { channel: `${host.url.origin}/beta/` } } },
      "beta/current.json": NEXT,
      ...version(LIVE.revision),
      [`beta/${NEXT.revision}/Root.qml`]: SILENT,
    });

    expect(explanation.gets).toEqual({ ...LIVE, channel: address });
    expect(listCodes(explanation)).toEqual(["live", "host-slow"]);
  });
});

test("gives a reason for each version, also twice the same one", async () => {
  const explanation = await explain(
    { "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 99 } } },
    { code: CODE, version: "1.1.0", revision: NEXT.revision },
  );

  expect(listCodes(explanation)).toEqual(["not-newer", "not-newer"]);
});

describe("a version that the app refuses", () => {
  const signed = `clock/${LIVE.revision}.signed.json`;

  test("can miss its signature behind a 403", async () => {
    const { causes } = await explain({ "clock/current.json": LIVE, [signed]: 403 }, { publicKeys: [keys.publicKey] });

    expect(causes[0]?.code).toBe("file-wrong");
    expect(causes[0]?.evidence).toEndWith("Without this file, the version has no signature.");
  });

  test("names only a few of its keys", async () => {
    const signers = Array.from({ length: 7 }, (_, index) => String(index).repeat(64));
    const signatures = Object.fromEntries([...signers, "\u001B[2J"].map((signer) => [signer, ""]));
    const explanation = await explain(
      { "clock/current.json": LIVE, [signed]: JSON.stringify({ signatures, files: [] }) },
      { publicKeys: [keys.publicKey] },
    );

    expect(listCodes(explanation)).toEqual(["other-key"]);
    expect(explanation.causes[0]?.evidence).toBe(
      `The version has 00000000…, 11111111…, 22222222…, 33333333…, 44444444…, and 2 more and the app has ${keys.publicKey.slice(0, 8)}….`,
    );
  });
});

describe("a long first file", () => {
  const path = `${LIVE.revision}.signed.json`;

  const explainSigned = async (note: string) => {
    const signed = JSON.parse(readFileSync(join(folder, "site", "signed", path), "utf8")) as object;
    const { causes } = await explain(
      { "clock/current.json": LIVE, [`clock/${path}`]: JSON.stringify({ ...signed, note }) },
      { publicKeys: [keys.publicKey] },
    );

    return causes[0];
  };

  test("has a limit for its characters, and not for its bytes", async () => {
    expect(await explainSigned("é".repeat(MOST_TEXT * 0.6))).toMatchObject({ code: "live" });
    expect(await explainSigned("e".repeat(MOST_TEXT))).toMatchObject({
      code: "file-wrong",
      evidence: expect.stringContaining("the answer is too long") as string,
    });
  });

  test("is wrong without a signature too", async () => {
    const explanation = await explain({
      "clock/current.json": LIVE,
      [`clock/${LIVE.revision}/Root.qml`]: " ".repeat(MOST_TEXT * 3 + 1),
    });

    expect(explanation.gets).toBeNull();
    expect(listCodes(explanation)).toEqual(["file-wrong"]);
  });
});

describe("a test device", () => {
  test("gets what another channel has", async () => {
    const explanation = await explain(
      {
        "clock/current.json": LIVE,
        "clock/devices.json": { devices: { [CODE]: { channel: `${host.url.origin}/beta/` } } },
        "beta/current.json": NEXT,
        ...version(NEXT.revision, "beta"),
      },
      { code: "acde-3467" },
    );

    expect(explanation.answer).toBe(
      `This device gets version 1.1.0 of ${host.url.origin}/beta/, because the device is a test device that gets what another channel has.`,
    );
  });

  test("gets the live version of its own channel when the other one has nothing", async () => {
    const explanation = await explain(
      {
        "clock/current.json": LIVE,
        "clock/devices.json": { devices: { [CODE]: { channel: `${host.url.origin}/beta/` } } },
        ...version(LIVE.revision),
      },
      { code: CODE },
    );

    expect(listCodes(explanation)).toEqual(["live", "nothing-live"]);
    expect(explanation.causes[1]?.kind).toBe("expected");
    expect(explanation.causes[1]?.evidence).toBe(
      `${host.url.origin}/beta/current.json has no version for this test device.`,
    );
  });

  test.each([
    [503, "devices-missing"],
    [`{"id": "${ID}", "api": 1, "devices": {"${CODE}": `, "devices-damaged"],
    [403, undefined],
    ["<!doctype html>", undefined],
  ] as const)("with a list that is %p", async (list, code) => {
    const explanation = await explain(
      { "clock/current.json": LIVE, "clock/devices.json": list, ...version(LIVE.revision) },
      { code: CODE },
    );

    expect(listCodes(explanation)).toEqual(code ? ["live", code] : ["live"]);
  });
});

describe("with the files of the channel", () => {
  const live = { live: LIVE, rollout: null };

  test("finds a host that sends an old file", async () => {
    const explanation = await explain(
      { "clock/current.json": LIVE, ...version(LIVE.revision) },
      { version: "1.0.1" },
      { current: { live: NEXT, rollout: null } },
    );

    expect(listCodes(explanation)).toEqual(["host-behind", "not-newer"]);
    expect(explanation.causes[0]?.evidence).toContain("1.1.0");
  });

  test("says last that an old file changes nothing for this device", async () => {
    const gone = await explain({}, { version: "2.0.0" }, { current: { live: NEXT, rollout: null } });
    const inside = await explain(
      { "clock/current.json": { ...LIVE, rollout: { ...NEXT, share: 98 } }, ...version(NEXT.revision) },
      { code: CODE },
      { current: { live: LIVE, rollout: { ...NEXT, share: 99 } } },
    );

    expect(listCodes(gone)).toEqual(["no-current", "host-behind"]);
    expect(listCodes(inside)).toEqual(["in-rollout", "host-behind"]);
  });

  test.each([
    [{ devices: {} }, "host-behind"],
    [404, "host-behind"],
    [503, "devices-missing"],
  ] as const)("finds a host that does not know the test device: %p", async (list, code) => {
    const explanation = await explain(
      { "clock/current.json": LIVE, "clock/devices.json": list },
      { version: "1.0.1", code: CODE },
      { current: live, devices: { [CODE]: NEXT } },
    );

    expect(listCodes(explanation)).toEqual([code, "not-newer"]);
    expect(explanation.causes[0]?.evidence).toContain(`${address}devices.json`);
  });

  test("finds an old file when only the other channel cannot send the newest version", async () => {
    const channel = `${host.url.origin}/beta/`;
    const explanation = await explain(
      {
        "clock/current.json": LIVE,
        "clock/devices.json": { devices: { [CODE]: { channel } } },
        "beta/current.json": NEXT,
        ...version(LIVE.revision),
      },
      { code: CODE },
      { current: { live: LIVE, rollout: { ...NEXT, share: 99 } }, devices: { [CODE]: { channel } } },
    );

    expect(explanation.gets?.version).toBe("1.0.1");
    expect(listCodes(explanation)).toEqual(["live", "host-behind", "file-wrong"]);
  });

  test("says that it does not compare the other channel of a test device", async () => {
    const channel = `${host.url.origin}/beta/`;
    const explanation = await explain(
      {
        "clock/current.json": LIVE,
        "clock/devices.json": { devices: { [CODE]: { channel } } },
        "beta/current.json": NEXT,
        ...version(NEXT.revision, "beta"),
      },
      { code: CODE },
      { current: live, devices: { [CODE]: { channel } }, differences: ["Root.qml: status 404"] },
    );

    expect(listCodes(explanation)).toEqual(["test-device-channel"]);
    expect(explanation.notChecked[0]).toBe(`The files of ${channel}. Ask about that channel to compare them.`);
  });

  test("puts a missing signature before a wrong file", async () => {
    const explanation = await explain(
      { "clock/current.json": LIVE },
      { publicKeys: [keys.publicKey] },
      { current: live, differences: ["extra.png: status 404"] },
    );

    expect(listCodes(explanation)).toEqual(["not-signed", "file-wrong"]);
  });

  test("names each wrong file once", async () => {
    const line = `${LIVE.revision}/Root.qml: status 404`;
    const explanation = await explain(
      { "clock/current.json": LIVE },
      {},
      { current: live, differences: [line, "extra.png: status 404"] },
    );

    expect(listCodes(explanation)).toEqual(["file-wrong"]);
    expect(explanation.causes[0]?.evidence).toBe(`${address}${line}\nextra.png: status 404`);
  });

  test("gives a signed version that has a wrong file next to it", async () => {
    const explanation = await explainDevice(
      { id: ID, address: `${channels.url.origin}/signed/` },
      { version: "1.0.0", publicKeys: [keys.publicKey] },
      { current: live, devices: {}, compare: async () => ["extra.png: status 404"] },
    );

    expect(explanation.answer).toStartWith("This device gets version 1.0.1, because it is the live version");
    expect(listCodes(explanation)).toEqual(["live", "file-wrong"]);
  });

  test("names the files that are different", async () => {
    const differences = Array.from({ length: 7 }, (_, index) => `${index}.qml: The host does not send this file.`);
    const explanation = await explain(
      { "clock/current.json": LIVE, ...version(LIVE.revision) },
      {},
      { current: live, differences },
    );

    expect(explanation.answer).toBe(
      "This device tries version 1.0.1, but the version can fail, because the host does not send all files of the version as they were published.",
    );
    expect(explanation.gets?.version).toBe("1.0.1");
    expect(listCodes(explanation)).toEqual(["file-wrong", "live"]);
    expect(explanation.causes[0]?.evidence?.split("\n")).toEqual([...differences.slice(0, 5), "and 2 more"]);
  });

  test("knows that updates are off", async () => {
    const explanation = await explain({}, {}, { current: { live: null, rollout: null } });

    expect(explanation.answer).toBe(
      "This device opens the installed version 1.0.0, because updates are off for this channel.",
    );
    expect(listCodes(explanation)).toEqual(["updates-off"]);
  });

  test("finds a host that lost current.json", async () => {
    expect(listCodes(await explain({}, {}, { current: live }))).toEqual(["host-behind"]);
  });
});

test("says that a channel has only a rollout", async () => {
  const explanation = await explain(
    { "clock/current.json": { version: "0.0.0", revision: "0".repeat(16), rollout: { ...NEXT, share: 1 } } },
    { code: CODE },
  );

  expect(listCodes(explanation)).toEqual(["outside-rollout", "nothing-live"]);
});

test("says what comes after a start that does not check", async () => {
  const explanation = await explain(
    { "clock/current.json": LIVE, ...version(LIVE.revision) },
    { failures: `checking ${LIVE.revision} 1` },
  );

  expect(explanation.gets).toBeNull();
  expect(listCodes(explanation)).toEqual(["stopped-during-check", "failed-before"]);
  expect(explanation.causes[0]?.evidence).toBe("The start after that gets version 1.0.1.");
});

test("says what the host answers in place of current.json", async () => {
  const [cause] = (await explain({ "clock/current.json": 403 })).causes;

  expect(cause).toMatchObject({
    code: "host-error",
    evidence: `${address}current.json: status 403. Some hosts answer so for a file that they do not have.`,
  });
});

test.each([
  ["http://127.0.0.1:1/clock/", {}, "host-silent"],
  ["http://updates.example.com/clock/", {}, "address-not-https"],
  ["https://updates.example.com/clock", {}, "address-not-accepted"],
  ["updates.example.com/clock/", {}, "address-not-accepted"],
  [address, { version: "1.0" }, "version-not-accepted"],
  [address, { publicKeys: ["abc"] }, "keys-not-accepted"],
] as const)("explains a mistake in the app: %s %p", async (place, device, code) => {
  const { gets, causes } = await explainDevice({ id: ID, address: place }, { version: "1.0.0", ...device });

  expect(gets).toBeNull();
  expect(causes.map((cause) => cause.code)).toEqual([code]);
});
