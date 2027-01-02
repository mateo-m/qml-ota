import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Explanation } from "../../src/explain.js";
import { createKeyPair } from "../../src/sign.js";
import { type Browser, createDashboard, createHost, type Host, ID, readJson } from "./host.ts";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

let revision: string;

beforeEach(async () => {
  host = createHost();
  revision = host.publish("1.0.1");
  dashboard = createDashboard(host, {
    channels: [
      { name: "clock", organization: "acme" },
      { name: "weather", organization: "globex" },
    ],
  });
  await dashboard.createAccount();
});

afterEach(() => host.close());

const ask = (device: object, channel = "clock", browser: Browser = dashboard.owner) =>
  browser.send("POST", `/api/channels/${channel}/explanation`, device);

const explain = async (device: object = {}) => {
  const { gets, causes } = await readJson<Explanation>(ask({ version: "1.0.0", ...device }));

  return { version: gets?.version ?? null, codes: causes.map(({ code }) => code) };
};

const report = (outcome: "opened" | "failed", version = "1.0.1") =>
  dashboard.send("POST", "/reports/clock/", { id: ID, api: 1, version, outcome }, {});

describe("the explanation of an update", () => {
  test("is for everyone who can see the channel", async () => {
    const member = await dashboard.createPerson("member");
    const answer = await ask({ version: "1.0.0" }, "clock", member);

    expect(await readJson(answer)).toMatchObject({
      answer: "This device gets version 1.0.1, because it is the live version, and it is newer than the installed one.",
      gets: { version: "1.0.1", revision, channel: host.address },
    });
    expect((await ask({ version: "1.0.0" }, "weather", member)).status).toBe(404);
    expect((await ask({ version: "1.0.0" }, "clock", dashboard.openBrowser())).status).toBe(401);
  });

  test("uses what the person knows about the device", async () => {
    const { publicKey } = createKeyPair();

    expect(await explain({ version: "1.0.1" })).toEqual({ version: null, codes: ["not-newer"] });
    expect(await explain({ version: "1.0.1", revision: "built-today" })).toEqual({ version: "1.0.1", codes: ["live"] });
    expect(await explain({ publicKeys: [publicKey] })).toEqual({ version: null, codes: ["not-signed"] });
    expect(await explain({ failures: `${revision} 3` })).toEqual({ version: null, codes: ["failed-on-device"] });
    expect((await ask({ version: "1.0.0", code: "KITCHEN" })).status).toBe(422);
    expect((await ask({})).status).toBe(422);
  });

  test("compares the host with the files of the channel", async () => {
    // The host sends a copy of the files, and the dashboard has the files themselves.
    const copy = join(host.site, "copy");

    cpSync(host.channelFolder, copy, { recursive: true });
    writeFileSync(join(copy, revision, "parts/Hand.qml"), "changed");
    rmSync(join(copy, revision, "parts/hand.png"));
    dashboard = createDashboard(host, { address: host.address.replace("/clock/", "/copy/") });
    await dashboard.createAccount();

    const { causes } = await readJson<Explanation>(ask({ version: "1.0.0" }));

    expect(causes).toMatchObject([{ code: "file-wrong" }, { code: "live" }]);
    expect(causes[0]?.evidence).toContain("parts/Hand.qml: 7 bytes that differ");
    expect(causes[0]?.evidence).toContain("parts/hand.png: status 404");
  });

  test("asks only its own channels about a test device", async () => {
    const code = "ACDEFGHJ";
    const requests: string[] = [];
    const other = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: ({ url }) => {
        requests.push(new URL(url).pathname);

        return new Response("Not found", { status: 404 });
      },
    });
    const beta = `${other.url.origin}/beta/`;
    const weather = `${other.url.origin}/weather/`;
    const give = (channel: string) =>
      writeFileSync(
        join(host.channelFolder, "devices.json"),
        JSON.stringify({ id: ID, api: 1, devices: { [code]: { channel } } }),
      );

    try {
      dashboard = createDashboard(host, {
        channels: [
          { name: "clock", organization: "acme" },
          { name: "beta", organization: "acme", address: beta },
          { name: "weather", organization: "globex", address: weather },
        ],
      });
      await dashboard.createAccount();
      give(beta);
      expect(await explain({ code })).toEqual({ version: "1.0.1", codes: ["live", "nothing-live"] });
      expect(requests).toEqual(["/beta/current.json"]);

      for (const channel of [`${other.url.origin}/private/`, weather]) {
        give(channel);

        const answer = await ask({ version: "1.0.0", code });

        expect(await answer.text()).toContain(`This test device gets what ${channel} has.`);
        expect(answer.status).toBe(409);
      }

      expect(requests).toEqual(["/beta/current.json"]);
    } finally {
      await other.stop(true);
    }
  });

  test("says when other devices reported failures of this version", async () => {
    await report("failed", "1.0.0");
    expect(await explain()).toEqual({ version: "1.0.1", codes: ["live"] });
    for (const outcome of ["opened", "failed", "opened"] as const) await report(outcome);

    const { causes } = await readJson<Explanation>(ask({ version: "1.0.0" }));

    expect(causes).toMatchObject([
      { code: "live" },
      {
        code: "failed-on-others",
        kind: "problem",
        evidence: "Reports of the last 14 days about version 1.0.1: 1 failed and 2 opened.",
      },
    ]);
  });

  test("keeps nothing about the device", async () => {
    // eslint-disable-next-line local/no-raw-sql -- This copies the database, and runs no SQL.
    const read = () => Buffer.from(dashboard.database.$client.serialize()).toString("latin1");

    await dashboard.read();
    expect((await ask({ version: "1.0.0", code: "ACDEFGHJ" })).status).toBe(200);
    expect(read()).toContain("clock");
    expect(read()).not.toContain("ACDEFGHJ");
  });
});
