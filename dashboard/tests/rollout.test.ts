import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testDevice } from "../server/schema.ts";
import { type Browser, createDashboard, createHost, type Host, ID, readJson } from "./host.ts";

const CODE = "ACDEFGHJ";

let host: Host;

let dashboard: ReturnType<typeof createDashboard>;

let first: string;

let second: string;

/** 1.0.1 is live, and 1.0.2 is there too. */
beforeEach(async () => {
  host = createHost();
  second = host.publish("1.0.2");
  first = host.publish("1.0.1");
  dashboard = createDashboard(host, {
    channels: [
      { name: "clock", organization: "acme" },
      { name: "beta", organization: "acme" },
      { name: "calendar", organization: "acme", id: "org.example.calendar" },
      { name: "weather", organization: "globex" },
    ],
  });
  await dashboard.createAccount();
  await dashboard.read();
});

afterEach(() => host.close());

const readFile = (name: string) => JSON.parse(readFileSync(join(host.channelFolder, name), "utf-8")) as unknown;

const writeFile = (name: string, values: object) =>
  writeFileSync(join(host.channelFolder, name), JSON.stringify({ id: ID, api: 1, ...values }));

const giveShare = (share: unknown, revision = second, browser: Browser = dashboard.owner) =>
  browser.send("PUT", "/api/channels/clock/live", { revision, share });

const stopRollout = (browser: Browser = dashboard.owner) => browser.send("DELETE", "/api/channels/clock/rollout");

const saveDevice = (body: object, code = CODE, browser: Browser = dashboard.owner) =>
  browser.send("PUT", `/api/channels/clock/devices/${code}`, body);

const removeDevice = (code = CODE, browser: Browser = dashboard.owner) =>
  browser.send("DELETE", `/api/channels/clock/devices/${code}`);

const readMessage = async (answer: Promise<Response>) => (await readJson<{ message: string }>(answer)).message;

const readLog = async () =>
  (
    await readJson<{ entries: { action: string; subject: string | null; detail: string | null }[] }>(
      dashboard.send("GET", "/api/organizations/acme/log"),
    )
  ).entries;

describe("a rollout", () => {
  test("starts, grows, and ends with a version for all devices", async () => {
    expect((await giveShare(10)).status).toBe(200);
    expect(readFile("current.json")).toMatchObject({
      version: "1.0.1",
      revision: first,
      rollout: { version: "1.0.2", revision: second, share: 10 },
    });
    expect((await giveShare(50)).status).toBe(200);
    expect(await dashboard.read()).toMatchObject({
      live: { version: "1.0.1" },
      rollout: { version: "1.0.2", share: 50 },
      served: { status: "same" },
    });
    expect((await giveShare(100)).status).toBe(200);
    expect(await dashboard.read()).toMatchObject({ live: { version: "1.0.2" }, rollout: null });
    expect((await readLog()).slice(0, 3)).toMatchObject([
      { action: "live", version: "1.0.2", person: "octocat" },
      { action: "rollout", version: "1.0.2", detail: "50", person: "octocat" },
      { action: "rollout", version: "1.0.2", detail: "10", person: "octocat" },
    ]);
  });

  test("stops, and the live version stays", async () => {
    await giveShare(10);
    expect((await stopRollout()).status).toBe(204);
    expect(readFile("current.json")).toEqual({ id: ID, api: 1, version: "1.0.1", revision: first });
    expect((await readLog())[0]).toMatchObject({ action: "rollout-stopped", version: "1.0.2", person: "octocat" });
    expect(await readMessage(stopRollout())).toBe("This channel has no rollout.");
  });

  test("goes to all devices when a page of an older dashboard sends no share", async () => {
    await dashboard.send("PUT", "/api/channels/clock/live", { revision: second });
    expect(await dashboard.read()).toMatchObject({ live: { version: "1.0.2" }, rollout: null });
  });

  test("ends when updates go off", async () => {
    await giveShare(10);
    expect((await dashboard.send("DELETE", "/api/channels/clock/live")).status).toBe(204);
    expect(existsSync(join(host.channelFolder, "current.json"))).toBe(false);
    expect(await dashboard.read()).toMatchObject({ live: null, rollout: null });
    expect((await readLog())[0]).toMatchObject({ action: "off" });
  });

  test.each([0, 101, 12.5])("refuses a share of %p", async (share) => {
    expect((await giveShare(share)).status).toBe(422);
    expect((await dashboard.read()).rollout).toBeNull();
  });

  test("is only for a role that can make versions live", async () => {
    const member = await dashboard.createPerson("member");

    expect((await giveShare(10, second, member)).status).toBe(403);
    await giveShare(10);
    expect((await stopRollout(member)).status).toBe(403);
    expect((await dashboard.read()).rollout).toMatchObject({ share: 10 });
  });

  test("from another program is in the activity once for each change, without a person", async () => {
    const write = (share: number) =>
      writeFile("current.json", {
        version: "1.0.1",
        revision: first,
        rollout: { version: "1.0.2", revision: second, share },
      });

    write(10);
    await dashboard.read();
    await dashboard.read();
    write(20);
    await dashboard.read();
    writeFile("current.json", { version: "1.0.1", revision: first });
    await dashboard.read();

    expect((await dashboard.read()).activity).toMatchObject([
      { action: "rollout-stopped", version: "1.0.2", person: null },
      { action: "rollout", detail: "20", person: null },
      { action: "rollout", detail: "10", person: null },
      { action: "changed", version: "1.0.1", person: null },
    ]);
  });
});

describe("a test device", () => {
  test("gets a version, and its name stays in the dashboard", async () => {
    expect((await saveDevice({ name: " Kitchen ", target: { revision: second } }, "acde-fghj")).status).toBe(204);
    expect(readFile("devices.json")).toEqual({
      id: ID,
      api: 1,
      devices: { [CODE]: { version: "1.0.2", revision: second } },
    });
    expect((await dashboard.read()).devices).toEqual([
      { code: CODE, name: "Kitchen", version: "1.0.2", revision: second },
    ]);
    expect((await readLog())[0]).toMatchObject({
      action: "device-assigned",
      subject: "Kitchen",
      version: "1.0.2",
      detail: null,
      person: "octocat",
    });
    expect((await dashboard.read()).live?.version).toBe("1.0.1");
  });

  test("gets the updates of another channel of the same app and organization", async () => {
    expect(await dashboard.read()).toMatchObject({ others: [{ name: "beta", address: host.address }] });
    expect((await saveDevice({ name: "Kitchen", target: { channel: "beta" } })).status).toBe(204);
    expect(readFile("devices.json")).toMatchObject({ devices: { [CODE]: { channel: host.address } } });
    expect((await readLog())[0]).toMatchObject({ action: "device-assigned", detail: "beta", version: null });

    for (const channel of ["calendar", "weather", "clock", "nowhere"])
      expect(await readMessage(saveDevice({ name: "Kitchen", target: { channel } }))).toBe(
        `There is no other channel ${channel} for this app.`,
      );
  });

  test("gets another name without a question to the host", async () => {
    await saveDevice({ name: "Kitchen", target: { revision: second } });

    const before = readFile("devices.json");

    rmSync(join(host.channelFolder, second), { recursive: true });
    expect((await saveDevice({ name: "Bedroom" })).status).toBe(204);
    expect(readFile("devices.json")).toEqual(before);
    expect((await dashboard.read()).devices).toMatchObject([{ name: "Bedroom", version: "1.0.2" }]);
  });

  test("leaves with its name", async () => {
    await saveDevice({ name: "Kitchen", target: { revision: second } });
    expect((await removeDevice()).status).toBe(204);
    expect((await dashboard.read()).devices).toEqual([]);
    expect(dashboard.database.select().from(testDevice).all()).toEqual([]);
    expect((await readLog())[0]).toMatchObject({ action: "device-removed", subject: "Kitchen" });
    expect((await removeDevice()).status).toBe(404);
  });

  test("of another program has no name", async () => {
    writeFile("devices.json", { devices: { [CODE]: { version: "1.0.2", revision: second } } });
    expect((await dashboard.read()).devices).toMatchObject([{ code: CODE, name: null }]);
  });

  test("needs the code of a device", async () => {
    expect(await readMessage(saveDevice({ name: "Kitchen", target: { revision: second } }, "KITCHEN"))).toContain(
      "This is not a device code",
    );
    expect((await saveDevice({ name: "Kitchen" }, "KITCHEN")).status).toBe(422);
    expect((await saveDevice({ name: " ", target: { revision: second } })).status).toBe(422);
    expect(existsSync(join(host.channelFolder, "devices.json"))).toBe(false);
  });

  test("is only for a role that can make versions live", async () => {
    await saveDevice({ name: "Kitchen", target: { revision: second } });

    const member = await dashboard.createPerson("member");

    expect((await saveDevice({ name: "Mine", target: { revision: first } }, CODE, member)).status).toBe(403);
    expect((await saveDevice({ name: "Mine" }, CODE, member)).status).toBe(403);
    expect((await removeDevice(CODE, member)).status).toBe(403);
    expect((await dashboard.read()).devices).toMatchObject([{ name: "Kitchen", version: "1.0.2" }]);
  });

  test("shows no name to the next organization of the channel", async () => {
    await saveDevice({ name: "Kitchen", target: { revision: second } });

    const moved = createDashboard(host, {
      channels: [{ name: "clock", organization: "globex" }],
      database: dashboard.database,
    });

    await moved.send("POST", "/api/auth/sign-in/email", {
      email: "octocat@example.com",
      password: "correct horse battery",
    });
    expect((await moved.read()).devices).toMatchObject([{ code: CODE, name: null }]);
  });
});
