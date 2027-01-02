import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { eq } from "drizzle-orm";

import { openDatabase } from "../server/database.ts";
import type { Plan } from "../server/plan.ts";
import { activity } from "../server/schema.ts";
import { type Host, ID, createDashboard, createHost, readJson } from "./host.ts";

let host: Host;

beforeEach(() => {
  host = createHost();
});

afterEach(() => host.close());

const open = async (plan: Plan, database = openDatabase(":memory:")) => {
  const dashboard = createDashboard(host, { database, plan });
  const channel = "/api/channels/clock";

  await dashboard.createAccount();

  return {
    ...dashboard,
    giveShare: (revision: string, share = 100) => dashboard.send("PUT", `${channel}/live`, { revision, share }),
    stopRollout: () => dashboard.send("DELETE", `${channel}/rollout`),
    turnOff: () => dashboard.send("DELETE", `${channel}/live`),
    assign: (revision: string) =>
      dashboard.send("PUT", `${channel}/devices/ACDEFGHJ`, { name: "Kitchen", target: { revision } }),
    removeDevice: () => dashboard.send("DELETE", `${channel}/devices/ACDEFGHJ`),
    report: (outcome: "opened" | "failed") =>
      dashboard.send("POST", "/reports/clock/", { id: ID, api: 1, version: "1.0.1", outcome }, {}),
  };
};

describe("a plan far above its limit", () => {
  const countUploads = () => ({ used: 1000, most: 10, corrections: 0 });

  test("refuses a new version, and says what still works", async () => {
    const dashboard = await open({ countUploads });
    const answer = await dashboard.upload("1.0.1");

    expect(answer.status).toBe(409);
    expect(await readJson(answer)).toMatchObject({
      message:
        "All 10 uploads of this plan are used. You can still go back to an older version, stop a rollout and turn updates off.",
    });
    expect((await dashboard.read()).versions).toEqual([]);
  });

  test("is not asked by anything that takes a broken version away, or that a device needs", async () => {
    const plan = { countUploads: () => countUploads() };
    const asked = spyOn(plan, "countUploads");
    const older = host.publish("1.0.1");
    const broken = host.publish("1.0.2");
    const dashboard = await open(plan);
    const getServed = async () => readJson(fetch(`${host.address}current.json`));

    expect(await getServed()).toMatchObject({ version: "1.0.2" });
    expect((await dashboard.report("failed")).status).toBe(204);
    expect((await dashboard.giveShare(older)).status).toBe(200);
    expect(await getServed()).toMatchObject({ version: "1.0.1" });
    expect((await dashboard.giveShare(broken, 50)).status).toBe(200);
    expect((await dashboard.giveShare(broken, 10)).status).toBe(200);
    expect((await dashboard.stopRollout()).status).toBe(204);
    expect(await getServed()).not.toHaveProperty("rollout");
    expect((await dashboard.assign(older)).status).toBe(204);
    expect((await dashboard.removeDevice()).status).toBe(204);
    expect((await dashboard.turnOff()).status).toBe(204);
    expect((await fetch(`${host.address}current.json`)).status).toBe(404);
    expect((await dashboard.read()).live).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  test("lets a correction pass, also when the plan got smaller", async () => {
    const dashboard = await open({ countUploads });

    await dashboard.report("failed");
    expect((await dashboard.upload("1.0.1")).status).toBe(200);
  });

  test("lets a person upload an older version again that they cannot go back to otherwise", async () => {
    const dashboard = await open({ countUploads });
    const older = host.publish("1.0.1");

    host.publish("1.0.2");
    // An older publisher did not write this file.
    rmSync(join(host.channelFolder, `${older}.json`));
    expect((await dashboard.giveShare(older)).status).toBe(404);
    expect((await dashboard.upload("1.0.1")).status).toBe(200);
    expect((await dashboard.giveShare(older)).status).toBe(200);
  });
});

describe("a correction above the limit", () => {
  const openWithOne = async () => {
    const database = openDatabase(":memory:");
    const countUploads = () => {
      const used = database.select().from(activity).where(eq(activity.action, "uploaded")).all().length;

      return { used, most: 1, corrections: Math.max(0, used - 1) };
    };
    const dashboard = await open({ countUploads }, database);

    expect((await dashboard.upload("1.0.1")).status).toBe(200);

    return dashboard;
  };

  test("needs a report of a device that could not open a version", async () => {
    const dashboard = await openWithOne();

    await dashboard.report("opened");
    expect((await dashboard.upload("1.0.2")).status).toBe(409);
    await dashboard.report("failed");
    expect((await dashboard.upload("1.0.2")).status).toBe(200);
  });

  test("is possible a few times, and not for ever", async () => {
    const dashboard = await openWithOne();

    await dashboard.report("failed");
    for (const version of ["1.0.2", "1.0.3", "1.0.4"]) expect((await dashboard.upload(version)).status).toBe(200);
    await dashboard.report("failed");
    expect((await dashboard.upload("1.0.5")).status).toBe(409);
  });
});

test("an app that left costs no query when its devices still send reports", async () => {
  const dashboard = await open({ countUploads: () => ({ used: 0, most: 0, corrections: 0 }) });
  // eslint-disable-next-line local/no-raw-sql -- It only looks whether Drizzle asks for something.
  const asked = spyOn(dashboard.database.$client, "prepare");
  const report = { id: ID, api: 1, version: "1.0.1", outcome: "failed" };

  expect((await dashboard.send("POST", "/reports/left/", report, {})).status).toBe(404);
  expect(asked).not.toHaveBeenCalled();
  await dashboard.report("failed");
  expect(asked).toHaveBeenCalled();
});
