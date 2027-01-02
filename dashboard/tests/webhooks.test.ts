import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";

import { eq } from "drizzle-orm";

import { createOutside } from "../server/outside.ts";
import { delivery, webhook } from "../server/schema.ts";
import { WEBHOOK_EVENTS } from "../shared/events.ts";
import { MOST_DELIVERIES, MOST_WEBHOOKS } from "../shared/limits.ts";
import { type Browser, createDashboard, createHost, type Host, ID, readJson } from "./host.ts";

type Shown = {
  id: string;
  event: string;
  status: string;
  attempts: number;
  answer: number | null;
  problem: string | null;
};

type Message = { type: string; timestamp: string; data: Record<string, unknown> };

const PATH = "/api/organizations/acme/webhooks";

const LOCAL = "http://localhost:3000";

/** A server that gets the messages, and answers as the test says. */
const createReceiver = () => {
  const received: { headers: Headers; text: string; message: Message }[] = [];
  const waiting: (() => void)[] = [];
  let answer: () => Response | Promise<Response> = () => new Response("ok");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const text = await request.text();

      received.push({ headers: request.headers, text, message: JSON.parse(text) as Message });
      for (const look of waiting.splice(0)) look();

      return answer();
    },
  });

  return {
    received,
    url: `http://localhost:${server.port}/hook`,
    port: server.port,
    setAnswer: (next: typeof answer) => {
      answer = next;
    },
    /** Waits until this many messages came. */
    waitFor: async (amount: number) => {
      while (received.length < amount) await new Promise<void>((resolve) => waiting.push(resolve));

      return received;
    },
    stop: () => server.stop(true),
  };
};

let host: Host;

let receiver: ReturnType<typeof createReceiver>;

let dashboard: ReturnType<typeof createDashboard>;

beforeEach(async () => {
  host = createHost();
  receiver = createReceiver();
  dashboard = createDashboard(host, { url: LOCAL });
  await dashboard.createAccount();
});

afterEach(async () => {
  await receiver.stop();
  await host.close();
});

const add = (values: object = {}, browser: Pick<Browser, "send"> = dashboard.owner) =>
  readJson<{ id: string; secret: string; message: string }>(
    browser.send("POST", PATH, { url: receiver.url, events: WEBHOOK_EVENTS, ...values }),
  );

const list = (id: string) => readJson<Shown[]>(dashboard.owner.send("GET", `${PATH}/${id}/deliveries`));

/** The receiver has the message a moment before the dashboard knows the answer. */
const waitForStatus = async (id: string, status: string) => {
  for (;;) {
    const [last] = await list(id);

    if (last?.status === status && last.attempts > 0) return last;
    await Bun.sleep(5);
  }
};

const sign = (secret: string, { headers, text }: { headers: Headers; text: string }) => {
  const key = Buffer.from(secret.replace("whsec_", ""), "base64");
  const content = `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${text}`;

  return `v1,${createHmac("sha256", key).update(content).digest("base64")}`;
};

const setTime = (nextAt: Date) => dashboard.database.update(delivery).set({ nextAt }).run();

const report = (outcome: string, version = "1.0.1") =>
  dashboard.owner.send("POST", "/reports/clock", { id: ID, api: 1, version, outcome });

describe("a webhook", () => {
  test("tells what happens to a channel, with a signature", async () => {
    const { secret } = await add();
    const { revision } = await readJson<{ revision: string }>(dashboard.upload("1.0.1"));

    await receiver.waitFor(1);
    await dashboard.owner.send("PUT", "/api/channels/clock/live", { revision });
    await receiver.waitFor(2);
    await dashboard.owner.send("DELETE", "/api/channels/clock/live");
    await receiver.waitFor(3);
    host.publish("1.0.2");
    await dashboard.read();
    await receiver.waitFor(4);
    await report("opened");
    await report("failed");
    await report("failed");
    await receiver.waitFor(5);
    await report("failed", "1.0.2");

    const messages = await receiver.waitFor(6);

    expect(messages.map(({ message: { type, data } }) => [type, data["version"], data["person"]])).toEqual([
      ["version.uploaded", "1.0.1", "octocat"],
      ["version.live", "1.0.1", "octocat"],
      ["updates.off", null, "octocat"],
      ["channel.changed", "1.0.2", null],
      ["version.failed", "1.0.1", null],
      ["version.failed", "1.0.2", null],
    ]);
    expect(messages[0]?.message.data).toMatchObject({ organization: "acme", channel: "clock", revision });
    expect(secret).toMatch(/^whsec_/);
    for (const message of messages) {
      expect(message.headers.get("webhook-signature")).toBe(sign(secret, message));
      expect(Math.abs(Number(message.headers.get("webhook-timestamp")) - Date.now() / 1000)).toBeLessThan(5);
    }
    expect(new Set(messages.map(({ headers }) => headers.get("webhook-id"))).size).toBe(6);
  });

  test("gets only the events that someone chose, and only of its organization", async () => {
    const two = createDashboard(host, {
      url: LOCAL,
      channels: [
        { name: "clock", organization: "acme" },
        { name: "weather", organization: "globex" },
      ],
    });

    await two.createAccount();
    await add({ events: ["version.live"] }, two.owner);
    await two.owner.send("POST", "/api/organizations/globex/webhooks", {
      url: receiver.url,
      events: ["version.uploaded"],
    });

    const { revision } = await readJson<{ revision: string }>(two.upload("1.0.1"));

    await two.owner.send("PUT", "/api/channels/clock/live", { revision });
    await receiver.waitFor(1);
    await Bun.sleep(50);
    expect(receiver.received.map(({ message }) => message.type)).toEqual(["version.live"]);
  });

  test("never holds up or breaks a change, and gives up on a receiver that does not answer", async () => {
    const { id } = await add();

    receiver.setAnswer(() => new Promise(() => undefined));

    const started = performance.now();

    expect((await dashboard.upload("1.0.1")).status).toBe(200);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(await waitForStatus(id, "waiting")).toMatchObject({ attempts: 1 });
    await receiver.waitFor(1);
    for (;;) {
      const [last] = await list(id);

      if (last?.problem) {
        expect(last.problem).toBe("localhost did not answer in 10 seconds.");
        break;
      }
      await Bun.sleep(100);
    }
  }, 20_000);

  test("breaks no change when something is wrong with the webhook itself", async () => {
    await add();

    const log = spyOn(console, "error").mockImplementation(() => {});

    const insert = dashboard.database.insert.bind(dashboard.database);

    dashboard.database.insert = (table) => {
      if (Object.is(table, delivery)) throw new Error("broken");

      return insert(table);
    };
    try {
      expect((await dashboard.upload("1.0.1")).status).toBe(200);
      while (log.mock.calls.length === 0) await Bun.sleep(5);
      expect(String(log.mock.calls[0]?.[0])).toContain("broken");
    } finally {
      log.mockRestore();
    }
  });

  test("tries again later each time, until it gives up", async () => {
    const { id } = await add();
    const waits: number[] = [];

    receiver.setAnswer(() => new Response("broken", { status: 500 }));
    await dashboard.upload("1.0.1");
    for (let attempt = 1; attempt <= 7; attempt++) {
      await receiver.waitFor(attempt);
      for (;;) {
        const [row] = dashboard.database.select().from(delivery).all();

        if (row && row.status !== "sending") {
          expect(row).toMatchObject({ attempts: attempt, answer: 500 });
          waits.push(Math.round(Math.max(0, row.nextAt.getTime() - Date.now()) / 60_000));
          break;
        }
        await Bun.sleep(5);
      }
      await dashboard.webhooks.deliverDue();
      expect(receiver.received).toHaveLength(attempt);
      setTime(new Date());
      await dashboard.webhooks.deliverDue();
    }

    expect(waits).toEqual([1, 5, 30, 120, 300, 600, 0]);
    expect(receiver.received).toHaveLength(7);
    expect(new Set(receiver.received.map(({ headers }) => headers.get("webhook-id"))).size).toBe(1);
    expect(await list(id)).toMatchObject([{ status: "failed", attempts: 7, answer: 500 }]);
  });

  test("gets a message after a restart, also one that the old server was just sending", async () => {
    await add();
    receiver.setAnswer(() => new Response(null, { status: 503 }));
    await dashboard.upload("1.0.1");
    await receiver.waitFor(1);
    await Bun.sleep(50);
    dashboard.database.update(delivery).set({ status: "sending" }).run();
    receiver.setAnswer(() => new Response("ok"));

    const restarted = createDashboard(host, { url: LOCAL, database: dashboard.database });

    await restarted.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(1);
    setTime(new Date());
    await restarted.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(2);
    expect(restarted.database.select({ status: delivery.status }).from(delivery).all()).toEqual([
      { status: "delivered" },
    ]);
  });

  test("gets each message once when several runs overlap", async () => {
    const { id } = await add();

    receiver.setAnswer(() => new Response(null, { status: 500 }));
    for (const version of ["1.0.1", "1.0.2", "1.0.3"]) await dashboard.upload(version);
    await receiver.waitFor(3);
    await Bun.sleep(50);
    receiver.setAnswer(async () => {
      await Bun.sleep(20);

      return new Response("ok");
    });
    setTime(new Date());
    await Promise.all(Array.from({ length: 5 }, () => dashboard.webhooks.deliverDue()));
    while ((await list(id)).some(({ status }) => status !== "delivered")) await Bun.sleep(5);
    expect(receiver.received).toHaveLength(6);
  });

  test("gets one message at a time, also when two go out at the same moment", async () => {
    const { id } = await add();
    const [found] = dashboard.database.select().from(webhook).all();
    const viewer = {
      organizationId: found?.organizationId ?? "",
      actor: { person: "octocat", email: "octocat@example.com", address: null, browser: null },
    };

    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);
    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);

    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response("ok");
    });

    const sent = (await list(id)).map((message) => dashboard.webhooks.sendAgain(viewer, id, message.id));

    await receiver.waitFor(3);
    await Bun.sleep(50);
    expect(receiver.received).toHaveLength(3);
    held.resolve();
    expect((await Promise.all(sent)).map(({ status }) => status).toSorted()).toEqual(["delivered", "waiting"]);
  });

  /** Many webhooks, each with one message. */
  const fill = async (amount: number, values: Pick<typeof delivery.$inferInsert, "status" | "nextAt">) => {
    await add();

    const [first] = dashboard.database.select().from(webhook).all();

    if (!first) throw new Error("There is no webhook.");
    for (let index = 0; index < amount; index++) {
      const webhookId = crypto.randomUUID();

      await dashboard.database.insert(webhook).values({ ...first, id: webhookId });
      await dashboard.database
        .insert(delivery)
        .values({ id: `msg_${webhookId}`, webhookId, event: "version.live", body: "{}", ...values });
    }
  };

  test("gets its turn also while many others have a lot to send", async () => {
    const { id } = await add();

    await fill(50, { status: "waiting", nextAt: new Date(0) });

    const busy = dashboard.database.select().from(delivery).all();

    await dashboard.database
      .insert(delivery)
      .values(busy.flatMap((row) => [1, 2, 3].map((index) => ({ ...row, id: `${row.id}_${index}` }))));

    const last = { webhookId: id, event: "version.live", body: "{}", status: "waiting" } as const;

    await dashboard.database.insert(delivery).values({ ...last, id: "msg_last", nextAt: new Date() });
    await dashboard.webhooks.deliverDue();

    const ids = receiver.received.map(({ headers }) => headers.get("webhook-id"));

    expect(ids).toHaveLength(201);
    expect(ids.indexOf("msg_last")).toBeLessThan(110);
  });

  test("leaves the last free place to only one of those that start at the same moment", async () => {
    await fill(49, { status: "sending", nextAt: new Date(Date.now() + 60_000) });
    await fill(10, { status: "waiting", nextAt: new Date(0) });

    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response("ok");
    });

    const run = dashboard.webhooks.deliverDue();

    await receiver.waitFor(1);
    await Bun.sleep(100);
    expect(receiver.received).toHaveLength(1);
    held.resolve();
    await run;
  });

  test("shares one limit of requests at once with all others", async () => {
    await fill(120, { status: "waiting", nextAt: new Date(0) });

    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response("ok");
    });

    const runs: Promise<void>[] = [];

    for (let run = 0; run < 3; run++) {
      runs.push(dashboard.webhooks.deliverDue());
      await receiver.waitFor(50);
      await Bun.sleep(100);
    }
    expect(receiver.received).toHaveLength(50);
    held.resolve();
    await Promise.all(runs);
    while (receiver.received.length < 120) await dashboard.webhooks.deliverDue();
    expect(new Set(receiver.received.map(({ headers }) => headers.get("webhook-id"))).size).toBe(120);
  });

  test("does not get a message later that was on its way when someone turned it off", async () => {
    const { id } = await add();
    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response(null, { status: 500 });
    });
    await dashboard.upload("1.0.1");
    await receiver.waitFor(1);
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: false });
    // It can still arrive.
    expect(await list(id)).toMatchObject([{ status: "waiting", problem: null }]);
    held.resolve();
    expect(await waitForStatus(id, "failed")).toMatchObject({ problem: "Someone turned the webhook off." });
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: true });
    setTime(new Date());
    await dashboard.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(1);
    expect(await list(id)).toMatchObject([{ status: "failed" }]);
  });

  test("does not get it later either when the webhook is on again before the result", async () => {
    const { id } = await add();
    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response(null, { status: 500 });
    });
    await dashboard.upload("1.0.1");
    await receiver.waitFor(1);
    for (const isOn of [false, true]) await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn });
    held.resolve();
    expect(await waitForStatus(id, "failed")).toMatchObject({ problem: "Someone turned the webhook off." });
  });

  test("ends a message whose server stopped while the webhook went off and on", async () => {
    const { id } = await add();
    const lost = { id: "msg_lost", webhookId: id, event: "version.live", body: "{}", nextAt: new Date(0) } as const;

    await dashboard.database.insert(delivery).values({ ...lost, status: "ending" });
    await dashboard.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(0);
    expect(await list(id)).toMatchObject([{ status: "failed", problem: "Someone turned the webhook off." }]);
  });

  test("shows a message that arrived after someone turned it off", async () => {
    const { id } = await add();
    const held = Promise.withResolvers<void>();

    receiver.setAnswer(async () => {
      await held.promise;

      return new Response("ok");
    });
    await dashboard.upload("1.0.1");
    await receiver.waitFor(1);
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: false });
    held.resolve();
    expect(await waitForStatus(id, "delivered")).toMatchObject({ answer: 200, problem: null });
  });

  test("does not get a message that a change added at the moment someone turned it off", async () => {
    const { id } = await add();
    const late = { id: "msg_late", webhookId: id, event: "version.live", body: "{}", nextAt: new Date(0) } as const;

    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: false });
    await dashboard.database.insert(delivery).values({ ...late, status: "waiting" });
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: true });
    await dashboard.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(0);
    expect(await list(id)).toMatchObject([{ status: "failed", problem: "Someone turned the webhook off." }]);
  });

  test("shows the result of the last time, not of an earlier one that answers late", async () => {
    const { id } = await add();
    const late = Promise.withResolvers<Response>();
    const held = Promise.withResolvers<Response>();
    const send = (path = "") => dashboard.owner.send("POST", `${PATH}/${id}/deliveries${path}`);

    receiver.setAnswer(() => late.promise);

    const first = send();

    await receiver.waitFor(1);
    setTime(new Date(0));
    receiver.setAnswer(() => new Response(null, { status: 500 }));
    await dashboard.webhooks.deliverDue();

    const failed = await waitForStatus(id, "failed");

    receiver.setAnswer(() => held.promise);

    const again = send(`/${failed.id}`);

    await receiver.waitFor(3);
    late.resolve(new Response("ok"));
    await first;
    expect(await list(id)).toMatchObject([{ status: "waiting" }]);
    held.resolve(new Response(null, { status: 404 }));
    expect(await readJson<Shown>(again)).toMatchObject({ status: "failed", answer: 404 });
  });

  test("can be turned off, and then gets nothing", async () => {
    const { id } = await add();

    receiver.setAnswer(() => new Response(null, { status: 500 }));
    await dashboard.upload("1.0.1");
    await receiver.waitFor(1);
    await waitForStatus(id, "waiting");
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: false });
    setTime(new Date());
    await dashboard.upload("1.0.2");
    await dashboard.webhooks.deliverDue();
    expect(receiver.received).toHaveLength(1);
    expect(await list(id)).toMatchObject([{ status: "failed", problem: "Someone turned the webhook off." }]);
    expect((await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`)).status).toBe(409);
  });

  test("can get a test, and a message again", async () => {
    const { id } = await add({ events: ["version.live"] });

    receiver.setAnswer(() => new Response(null, { status: 404 }));

    const failed = await readJson<Shown>(dashboard.owner.send("POST", `${PATH}/${id}/deliveries`));

    expect(failed).toMatchObject({ event: "test", status: "failed", answer: 404 });
    receiver.setAnswer(() => new Response(null, { status: 204 }));
    expect(await readJson<Shown>(dashboard.owner.send("POST", `${PATH}/${id}/deliveries/${failed.id}`))).toMatchObject({
      status: "delivered",
      answer: 204,
    });
    expect(receiver.received.map(({ headers }) => headers.get("webhook-id"))).toEqual([failed.id, failed.id]);
  });

  test("keeps only the last deliveries", async () => {
    const { id } = await add();

    for (let index = 0; index < MOST_DELIVERIES + 5; index++) {
      await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);
      await Bun.sleep(1);
    }
    expect(dashboard.database.select().from(delivery).all().length).toBeLessThanOrEqual(MOST_DELIVERIES + 1);
  });

  test("keeps only the last deliveries also while there is always more to send", async () => {
    const { id } = await add();
    const row = { webhookId: id, event: "version.live", body: "{}", nextAt: new Date(0) } as const;
    const held = Promise.withResolvers<void>();

    await dashboard.database.insert(delivery).values([
      ...Array.from({ length: MOST_DELIVERIES + 5 }, (_, index) => ({
        ...row,
        id: `msg_old_${index}`,
        status: "delivered" as const,
        createdAt: new Date(index),
      })),
      ...["msg_a", "msg_b"].map((id) => ({ ...row, id, status: "waiting" as const })),
    ]);
    receiver.setAnswer(async () => {
      if (receiver.received.length > 1) await held.promise;

      return new Response("ok");
    });

    const run = dashboard.webhooks.deliverDue();

    await receiver.waitFor(2);

    const rows = dashboard.database.select().from(delivery).all().length;

    held.resolve();
    await run;
    expect(rows).toBe(MOST_DELIVERIES + 1);
  });

  test("has its message in the database before the change is done", async () => {
    const { id } = await add();

    dashboard.webhooks.tell("acme", { type: "updates.off", channel: "clock", version: null });
    expect(dashboard.database.select().from(delivery).all()).toMatchObject([
      { webhookId: id, event: "updates.off", status: "waiting" },
    ]);
    await receiver.waitFor(1);
  });

  test("tells of a failure once a day, and only for a version that the channel has", async () => {
    await add({ events: ["version.failed"] });
    host.publish("1.0.1");
    for (let patch = 0; patch < 250; patch++) await report("failed", `9.9.${patch}`);
    await report("failed", "1.0.1");
    await report("failed", "1.0.1");
    await receiver.waitFor(1);
    await report("failed", "9.9.0");
    await Bun.sleep(50);
    expect(receiver.received.map(({ message }) => message.data["version"])).toEqual(["1.0.1"]);
  });

  test("keeps the last deliveries also when many are from the same moment", async () => {
    const { id } = await add();
    const createdAt = new Date(Date.now() - 1000);

    await dashboard.database.insert(delivery).values(
      Array.from({ length: MOST_DELIVERIES + 5 }, (_, index) => ({
        id: `msg_${index}`,
        webhookId: id,
        event: "version.live" as const,
        body: "{}",
        status: "delivered" as const,
        nextAt: createdAt,
        createdAt,
      })),
    );

    const sent = await readJson<Shown>(dashboard.owner.send("POST", `${PATH}/${id}/deliveries`));
    const shown = await list(id);

    expect(shown[0]?.id).toBe(sent.id);
    expect(shown).toHaveLength(MOST_DELIVERIES);
    expect(dashboard.database.select().from(delivery).all()).toHaveLength(MOST_DELIVERIES);
  });

  test("signs with each old secret for a day, also after two changes", async () => {
    const { id, secret } = await add();
    const replace = () => readJson<{ secret: string }>(dashboard.owner.send("POST", `${PATH}/${id}/secret`));
    const secrets = [secret, (await replace()).secret, (await replace()).secret].reverse();

    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);

    const [message] = receiver.received;

    if (!message) throw new Error("There is no message.");
    expect(message.headers.get("webhook-signature")?.split(" ")).toEqual(
      secrets.map((secret) => sign(secret, message)),
    );
  });

  test("ends no old secret early when someone replaces it many times", async () => {
    const { id, secret } = await add();
    const replace = async () => (await dashboard.owner.send("POST", `${PATH}/${id}/secret`)).status;

    for (let times = 0; times < 10; times++) expect(await replace()).toBe(200);
    expect(await replace()).toBe(409);
    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);

    const [message] = receiver.received;

    if (!message) throw new Error("There is no message.");
    expect(message.headers.get("webhook-signature")?.split(" ").at(-1)).toBe(sign(secret, message));
  });

  test("gives only one new secret when two people replace it at the same moment", async () => {
    const { id } = await add();
    const answers = await Promise.all(
      Array.from({ length: 2 }, () => dashboard.owner.send("POST", `${PATH}/${id}/secret`)),
    );

    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409]);
  });

  test("shows its secret once, and signs with the old one too after a change", async () => {
    const { id, secret } = await add();
    const replaced = await readJson<{ secret: string }>(dashboard.owner.send("POST", `${PATH}/${id}/secret`));

    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);

    const [message] = receiver.received;

    expect(replaced.secret).not.toBe(secret);
    expect(message?.headers.get("webhook-signature")?.split(" ")).toEqual(
      [replaced.secret, secret].map((secret) => sign(secret, message ?? { headers: new Headers(), text: "" })),
    );

    const [stored] = dashboard.database.select().from(webhook).all();
    const oldSecrets = (stored?.oldSecrets ?? []).map(({ secret }) => ({ secret, until: Date.now() }));

    expect(oldSecrets).toHaveLength(1);
    dashboard.database.update(webhook).set({ oldSecrets }).run();
    await dashboard.owner.send("POST", `${PATH}/${id}/deliveries`);
    expect(receiver.received[1]?.headers.get("webhook-signature")?.split(" ")).toHaveLength(1);

    const shown = await (await dashboard.owner.send("GET", PATH)).text();
    const rows = JSON.stringify(dashboard.database.select().from(webhook).all());

    expect(shown).not.toMatch(/secret/i);
    for (const text of [secret, replaced.secret]) {
      expect(rows).not.toContain(text);
      expect(rows).not.toContain(text.replace("whsec_", ""));
    }
  });

  test("belongs to its organization, and needs a role that can manage it", async () => {
    const two = createDashboard(host, {
      url: LOCAL,
      channels: [
        { name: "clock", organization: "acme" },
        { name: "weather", organization: "globex" },
      ],
    });

    await two.createAccount();

    const { id } = await add({}, two.owner);
    const member = await two.createPerson("member");
    const admin = await two.createPerson("admin");
    const other = await two.createPerson("owner", "other", "globex");

    expect((await admin.send("GET", PATH)).status).toBe(200);
    for (const [method, path, body] of [
      ["GET", "", undefined],
      ["POST", "", { url: receiver.url, events: ["version.live"] }],
      ["PUT", `/${id}`, { url: receiver.url, events: ["version.live"] }],
      ["DELETE", `/${id}`, undefined],
      ["PUT", `/${id}/on`, { isOn: false }],
      ["POST", `/${id}/secret`, undefined],
      ["GET", `/${id}/deliveries`, undefined],
      ["POST", `/${id}/deliveries`, undefined],
      ["POST", `/${id}/deliveries/msg_1`, undefined],
    ] as const) {
      expect((await member.send(method, `${PATH}${path}`, body)).status).toBe(403);
      expect((await other.send(method, `${PATH}${path}`, body)).status).toBe(404);
      if (path !== "") {
        expect((await other.send(method, `/api/organizations/globex/webhooks${path}`, body)).status).toBe(404);
      }
      expect((await two.openBrowser().send(method, `${PATH}${path}`, body)).status).toBe(401);
    }
    expect(receiver.received).toHaveLength(0);
    expect(two.database.select({ isOn: webhook.isOn }).from(webhook).where(eq(webhook.id, id)).all()).toEqual([
      { isOn: true },
    ]);
  });

  test("has a limit for each organization", async () => {
    for (let index = 0; index < MOST_WEBHOOKS; index++) expect((await add()).id).toBeString();
    expect((await add()).message).toBe(`An organization can have ${MOST_WEBHOOKS} webhooks. Delete one first.`);
  });

  test("has the same limit for many at the same moment", async () => {
    await Promise.all(Array.from({ length: 30 }, () => add()));
    expect(dashboard.database.select().from(webhook).all()).toHaveLength(MOST_WEBHOOKS);
  });

  test("writes the log, without the path of the address", async () => {
    const { id } = await add({ url: `${receiver.url}/token-in-the-path` });

    await dashboard.owner.send("PUT", `${PATH}/${id}`, { url: receiver.url, events: ["version.live"] });
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: false });
    await dashboard.owner.send("PUT", `${PATH}/${id}/on`, { isOn: true });
    await dashboard.owner.send("POST", `${PATH}/${id}/secret`);
    await dashboard.owner.send("DELETE", `${PATH}/${id}`);

    const answer = await (await dashboard.owner.send("GET", "/api/organizations/acme/log")).text();
    const { entries } = JSON.parse(answer) as { entries: { action: string; subject: string; person: string }[] };

    expect(answer).not.toContain("token-in-the-path");
    expect(entries.filter(({ action }) => action.startsWith("webhook")).map(({ action }) => action)).toEqual([
      "webhook-deleted",
      "webhook-secret-replaced",
      "webhook-on",
      "webhook-off",
      "webhook-changed",
      "webhook-added",
    ]);
    expect(entries[0]).toMatchObject({ subject: `localhost:${receiver.port}`, person: "octocat" });
  });
});

describe("the address of a webhook", () => {
  const openPublic = async (addresses: readonly string[] = ["127.0.0.1"]) => {
    const names = {
      findAddresses: async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
      findTexts: async () => [],
    };
    const open = createDashboard(host, { names });

    await open.createAccount();

    return open;
  };

  test("must be public and use https", async () => {
    const { owner } = await openPublic();

    for (const url of [
      "http://example.com/hook",
      "ftp://example.com/hook",
      "not an address",
      "https://localhost/hook",
      "https://hooks.localhost/hook",
      "https://127.0.0.1/hook",
      "https://2130706433/hook",
      "https://0x7f.1/hook",
      "https://0.0.0.0/hook",
      "https://10.0.0.1/hook",
      "https://172.16.0.1/hook",
      "https://192.168.1.1/hook",
      "https://100.64.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://168.63.129.16/machine",
      "https://[::ffff:168.63.129.16]/machine",
      "https://[64:ff9b::a83f:8110]/machine",
      "https://[2002:a83f:8110::]/machine",
      "https://metadata.google.internal/computeMetadata",
      "https://[::1]/hook",
      "https://[::]/hook",
      "https://[fe80::1]/hook",
      "https://[fd00:ec2::254]/hook",
      "https://[::ffff:127.0.0.1]/hook",
      "https://[64:ff9b::7f00:1]/hook",
      "https://name:password@example.com/hook",
    ]) {
      const answer = await owner.send("POST", PATH, { url, events: ["version.live"] });

      expect([url, answer.status]).toEqual([url, 422]);
    }
    expect((await owner.send("POST", PATH, { url: "https://example.com/hook", events: ["version.live"] })).status).toBe(
      200,
    );
    // Only a dashboard on localhost can use it for a local receiver.
    expect((await add({ url: "http://192.168.1.1/hook" })).message).toBe("Use an address that starts with https://.");
  });

  test("is checked again when it is used, with all that the DNS says", async () => {
    for (const addresses of [
      ["127.0.0.1"],
      ["::1"],
      ["10.0.0.1"],
      ["169.254.169.254"],
      ["::ffff:10.0.0.1"],
      ["168.63.129.16"],
      ["::ffff:168.63.129.16"],
      ["93.184.216.34", "192.168.1.1"],
    ]) {
      const { owner } = await openPublic(addresses);
      const { id } = await add({ url: `https://hooks.example.com:${receiver.port}/hook` }, owner);

      expect(await readJson<Shown>(owner.send("POST", `${PATH}/${id}/deliveries`))).toMatchObject({
        status: "failed",
        answer: null,
        problem: "hooks.example.com is not on the public internet.",
      });
    }
    expect(receiver.received).toHaveLength(0);
  });

  test("gets no second request for a redirect", async () => {
    const inside = createReceiver();
    const { id } = await add();

    receiver.setAnswer(() => Response.redirect(inside.url, 307));
    expect(await readJson<Shown>(dashboard.owner.send("POST", `${PATH}/${id}/deliveries`))).toMatchObject({
      status: "failed",
      answer: 307,
    });
    expect(inside.received).toHaveLength(0);
    await inside.stop();
  });

  test("cannot fill the memory with its answer", async () => {
    const outside = createOutside(LOCAL);

    receiver.setAnswer(() => new Response("x".repeat(2000)));
    expect(
      String(
        await outside
          .send(receiver.url, { method: "POST", body: "{}", mostBytes: 1000 })
          .catch((error: unknown) => error),
      ),
    ).toContain("too large");
    expect(await outside.send(receiver.url, { method: "POST", body: "{}", mostBytes: 2000 })).toMatchObject({
      status: 200,
    });
  });
});
