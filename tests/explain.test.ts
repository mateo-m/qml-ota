import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Current } from "../src/current.js";
import { type Device, explainDevice } from "../src/explain.js";
import { createChannels, keys, otherKeys } from "./channels.js";
import { CODE, EXPLAINED } from "./explained.js";

const ID = "org.example.clock";

const LIVE = { version: "1.0.1", revision: "0123456789abcdef" };

const NEXT = { version: "1.1.0", revision: "fedcba9876543210" };

const folder = mkdtempSync(join(tmpdir(), "quilm-"));

const channels = createChannels(folder);

const names = { key: keys.publicKey, otherKey: otherKeys.publicKey };

const requests: string[] = [];

let files: Readonly<Record<string, unknown>> = {};

/** A number is the status of an error, and everything else is a file. */
const host = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: ({ url }) => {
    const { pathname, search } = new URL(url);
    const file = files[pathname.slice(1)];

    requests.push(pathname + search.replace(/\d+$/, ""));
    if (typeof file === "number") return new Response("Error", { status: file });
    if (file === undefined) return new Response("Not found", { status: 404 });

    return typeof file === "string" ? new Response(file) : Response.json({ id: ID, api: 1, ...file });
  },
});

const address = `${host.url.origin}/clock/`;

const version = (revision: string, channel = "clock") => ({ [`${channel}/${revision}/Root.qml`]: "Item {}" });

afterAll(async () => {
  await Promise.all([channels.stop(true), host.stop(true)]);
  rmSync(folder, { recursive: true, force: true });
});

const explain = (
  given: Readonly<Record<string, unknown>>,
  device: Partial<Device> = {},
  stored?: { current: Current; differences?: string[] },
) => {
  files = given;

  return explainDevice(
    { id: ID, address },
    { version: "1.0.0", ...device },
    stored && { current: stored.current, compare: async () => stored.differences ?? [] },
  );
};

const listCodes = ({ causes }: Awaited<ReturnType<typeof explain>>) => causes.map(({ code }) => code);

test.each(EXPLAINED.map((row) => [[row.channel, ...(row.keys ?? [])].join(" "), row.code, row] as const))(
  "%s: %s",
  async (_, code, row) => {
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
    expect(explanation.causes[1]?.evidence).toEndWith(`/clock/${NEXT.revision}/Root.qml: status 403`);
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

    expect(listCodes(explanation)).toEqual(["live", "no-current"]);
    expect(explanation.causes[1]?.evidence).toBe(`${host.url.origin}/beta/current.json`);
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

  test("names the files that are different", async () => {
    const differences = Array.from({ length: 7 }, (_, index) => `${index}.qml: The host does not send this file.`);
    const explanation = await explain(
      { "clock/current.json": LIVE, ...version(LIVE.revision) },
      {},
      { current: live, differences },
    );

    expect(listCodes(explanation)).toEqual(["live", "file-wrong"]);
    expect(explanation.causes[1]?.evidence?.split("\n")).toEqual([...differences.slice(0, 5), "and 2 more"]);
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

  expect(cause).toMatchObject({ code: "host-error", evidence: `${address}current.json: status 403` });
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
