import { and, asc, desc, eq, gt, inArray, lte, ne, notExists, notInArray, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { Problem } from "../../src/problem.js";
import { type DeliveredEvent, isWebhookEvent, WEBHOOK_EVENTS, type WebhookEvent } from "../shared/events.ts";
import { MOST_DELIVERIES, MOST_WEBHOOKS } from "../shared/limits.ts";
import { type Database, runTogether } from "./database.ts";
import { type Actor, logOrganization } from "./log.ts";
import type { Outside } from "./outside.ts";
import { delivery, organization, webhook } from "./schema.ts";
import type { Vault } from "./vault.ts";

const MINUTE_MS = 60 * 1000;

const HOUR_MS = 60 * MINUTE_MS;

/** How long to wait after each failed attempt. After the last one the delivery has failed. */
const WAITS_MS = [MINUTE_MS, 5 * MINUTE_MS, 30 * MINUTE_MS, 2 * HOUR_MS, 5 * HOUR_MS, 10 * HOUR_MS];

/** After this time an attempt without a result belonged to a server that stopped. It is longer than any request. */
const LEASE_MS = MINUTE_MS;

const OLD_SECRET_MS = 24 * HOUR_MS;

/** One slow receiver must not hold up all others, and many must not take all connections. All runs share this. */
const MOST_AT_ONCE = 50;

const PURPOSE = "webhook secret";

const PREFIX = "whsec_";

type Viewer = { readonly organizationId: string; readonly actor: Actor };

type Values = { readonly url: string; readonly events: readonly WebhookEvent[] };

/** What happened to a channel, as the receiver gets it. */
export type ChannelEvent = {
  readonly type: WebhookEvent;
  readonly channel: string;
  readonly version: string | null;
  readonly revision?: string | null;
  readonly person?: string | null;
};

type Delivery = typeof delivery.$inferSelect;

type Options = { readonly database: Database; readonly vault: Vault; readonly outside: Outside };

const createSecret = () => `${PREFIX}${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64")}`;

/** Signs as https://www.standardwebhooks.com describes, so that a receiver can use a library for it. */
const sign = async (secret: string, text: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(secret.slice(PREFIX.length), "base64"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  return `v1,${Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))).toString("base64")}`;
};

/** An address can hold a token, and more people read the log than see the webhooks. */
const getName = (url: string) => new URL(url).host;

const deliveryShown = {
  id: delivery.id,
  event: delivery.event,
  status: delivery.status,
  attempts: delivery.attempts,
  nextAt: delivery.nextAt,
  answer: delivery.answer,
  problem: delivery.problem,
  createdAt: delivery.createdAt,
};

const showDelivery = ({ status, nextAt, createdAt, ...known }: Pick<Delivery, keyof typeof deliveryShown>) => ({
  ...known,
  status: status === "sending" ? "waiting" : status,
  next: status === "waiting" ? nextAt.getTime() : null,
  created: createdAt.getTime(),
});

/** Tells other servers what happened to the channels of an organization. */
export const createWebhooks = ({ database, vault, outside }: Options) => {
  const other = alias(delivery, "other");

  const isDue = () => and(inArray(delivery.status, ["waiting", "sending"]), lte(delivery.nextAt, new Date()));

  const isFinished = () => notInArray(delivery.status, ["waiting", "sending"]);

  /** A receiver gets one message at a time. */
  const isFree = () =>
    notExists(
      database
        .select({ id: other.id })
        .from(other)
        .where(and(eq(other.webhookId, delivery.webhookId), eq(other.status, "sending"), gt(other.nextAt, new Date()))),
    );

  const isBelowLimit = () =>
    notExists(
      database
        .select({ id: other.id })
        .from(other)
        .where(and(eq(other.status, "sending"), gt(other.nextAt, new Date())))
        .limit(1)
        .offset(MOST_AT_ONCE - 1),
    );

  /** Takes the oldest delivery that is due. Another server or another run that asks at the same moment gets nothing. */
  const claim = async (which: SQL) => {
    const [next] = await database
      .select({ id: delivery.id, attempts: delivery.attempts })
      .from(delivery)
      .innerJoin(webhook, and(eq(webhook.id, delivery.webhookId), eq(webhook.isOn, true)))
      .where(and(which, isDue(), isFree(), isBelowLimit()))
      .orderBy(asc(delivery.nextAt))
      .limit(1);

    if (!next) return null;

    const [claimed] = await database
      .update(delivery)
      .set({ status: "sending", attempts: next.attempts + 1, nextAt: new Date(Date.now() + LEASE_MS) })
      .where(and(eq(delivery.id, next.id), eq(delivery.attempts, next.attempts), isDue(), isFree(), isBelowLimit()))
      .returning();

    return claimed ?? null;
  };

  const post = async ({ id, webhookId, body }: Delivery) => {
    const [found] = await database.select().from(webhook).where(eq(webhook.id, webhookId));

    if (!found) throw new Problem(404, "This webhook does not exist any more.");

    const { url, secret, oldSecret, oldSecretUntil } = found;
    const timestamp = Math.floor(Date.now() / 1000);
    const secrets = [secret, ...(oldSecret && oldSecretUntil && oldSecretUntil > new Date() ? [oldSecret] : [])];
    const signatures = await Promise.all(
      secrets.map(async (secret) => sign(await vault.decrypt(PURPOSE, secret), `${id}.${timestamp}.${body}`)),
    );

    return outside.send(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Quilm",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
      },
      body,
    });
  };

  const attempt = async (claimed: Delivery) => {
    const { answer, problem } = await post(claimed).then(
      ({ status }) => ({ answer: status, problem: null }),
      (error: unknown) => {
        if (!(error instanceof Problem)) console.error(error);

        return { answer: null, problem: error instanceof Problem ? error.message : "The dashboard could not send it." };
      },
    );
    const isDelivered = answer !== null && answer >= 200 && answer < 300;
    const wait = claimed.event === "test" ? undefined : WAITS_MS[claimed.attempts - 1];

    await database
      .update(delivery)
      .set({
        answer,
        problem,
        status: isDelivered ? "delivered" : wait === undefined ? "failed" : "waiting",
        nextAt: new Date(Date.now() + (wait ?? 0)),
      })
      .where(
        and(
          eq(delivery.id, claimed.id),
          eq(delivery.attempts, claimed.attempts),
          // Someone can turn the webhook off in the meantime. That ends the delivery, unless it arrives after all.
          isDelivered ? undefined : eq(delivery.status, "sending"),
        ),
      );
  };

  /** Sends all that is due. A timer calls it, or a cron, and several runs can overlap. */
  const deliverDue = async () => {
    const due = await database
      .selectDistinct({ id: delivery.webhookId })
      .from(delivery)
      .innerJoin(webhook, and(eq(webhook.id, delivery.webhookId), eq(webhook.isOn, true)))
      .where(and(isDue(), isFree()))
      .limit(MOST_AT_ONCE);

    await Promise.all(
      due.map(async ({ id }) => {
        const which = eq(delivery.webhookId, id);

        for (let claimed = await claim(which); claimed; claimed = await claim(which)) await attempt(claimed);
      }),
    );
  };

  const add = async (webhookId: string, event: DeliveredEvent, data: object) => {
    const now = new Date();
    const id = `msg_${crypto.randomUUID()}`;
    const isOfWebhook = eq(delivery.webhookId, webhookId);

    await database.insert(delivery).values({
      id,
      webhookId,
      event,
      body: JSON.stringify({ type: event, timestamp: now.toISOString(), data }),
      status: "waiting",
      nextAt: now,
    });

    const [extra] = await database
      .select({ createdAt: delivery.createdAt })
      .from(delivery)
      .where(and(isOfWebhook, isFinished()))
      .orderBy(desc(delivery.createdAt))
      .limit(1)
      .offset(MOST_DELIVERIES);

    if (extra) {
      await database.delete(delivery).where(and(isOfWebhook, isFinished(), lte(delivery.createdAt, extra.createdAt)));
    }

    return id;
  };

  const tell = async (slug: string, { type, channel, version, revision = null, person = null }: ChannelEvent) => {
    const webhooks = await database
      .select({ id: webhook.id, events: webhook.events })
      .from(webhook)
      .innerJoin(organization, eq(organization.id, webhook.organizationId))
      .where(and(eq(organization.slug, slug), eq(webhook.isOn, true)));
    const interested = webhooks.filter(({ events }) => events.includes(type));

    if (interested.length === 0) return;

    for (const { id } of interested) {
      await add(id, type, { organization: slug, channel, version, revision, person });
    }
    await deliverDue();
  };

  const find = async ({ organizationId }: Viewer, id: string) => {
    const [found] = await database
      .select()
      .from(webhook)
      .where(and(eq(webhook.organizationId, organizationId), eq(webhook.id, id)));

    if (!found) throw new Problem(404, "This webhook does not exist any more.");

    return found;
  };

  const readValues = ({ url, events }: Values) => ({
    url: outside.checkAddress(url).href,
    events: WEBHOOK_EVENTS.filter((event) => events.includes(event)),
  });

  const log = (
    { organizationId, actor }: Viewer,
    action: Parameters<typeof logOrganization>[1]["action"],
    url: string,
    before?: string,
  ) => logOrganization(database, { organizationId, action, subject: getName(url), before: before ?? null, ...actor });

  const readDeliveries = (webhookId: string, rows: number) =>
    database
      .select(deliveryShown)
      .from(delivery)
      .where(eq(delivery.webhookId, webhookId))
      .orderBy(desc(delivery.createdAt))
      .limit(rows);

  const deliverNow = async (id: string) => {
    const claimed = await claim(eq(delivery.id, id));

    if (claimed) await attempt(claimed);

    const [sent] = await database.select(deliveryShown).from(delivery).where(eq(delivery.id, id));

    if (!sent) throw new Problem(404, "This delivery does not exist any more.");

    return showDelivery(sent);
  };

  const openOn = async (viewer: Viewer, id: string) => {
    if (!(await find(viewer, id)).isOn) throw new Problem(409, "This webhook is off. Turn it on first.");
  };

  return {
    deliverDue,

    /** The change that caused the event is done, so it never waits for this and never fails with it. */
    tell: (slug: string, event: ChannelEvent) => {
      tell(slug, event).catch((error: unknown) => {
        console.error(error);
      });
    },

    list: async ({ organizationId }: Viewer) => {
      const webhooks = await database
        .select({ id: webhook.id, url: webhook.url, events: webhook.events, isOn: webhook.isOn })
        .from(webhook)
        .where(eq(webhook.organizationId, organizationId))
        .orderBy(asc(webhook.createdAt));

      return Promise.all(
        webhooks.map(async ({ events, ...known }) => ({
          ...known,
          events: events.filter(isWebhookEvent),
          last: (await readDeliveries(known.id, 1)).map(showDelivery)[0]?.status ?? null,
        })),
      );
    },

    /** Answers with the secret, which nobody can read again. */
    create: async (viewer: Viewer, values: Values) => {
      const { organizationId } = viewer;
      const clean = readValues(values);
      const id = crypto.randomUUID();
      const secret = createSecret();
      const encrypted = await vault.encrypt(PURPOSE, secret);
      const last = database
        .select({ id: webhook.id })
        .from(webhook)
        .where(eq(webhook.organizationId, organizationId))
        .limit(1)
        .offset(MOST_WEBHOOKS - 1);
      const isAdded = await runTogether(
        database,
        [database.insert(webhook).values({ id, organizationId, ...clean, secret: encrypted })],
        database
          .select({ id: organization.id })
          .from(organization)
          .where(and(eq(organization.id, organizationId), notExists(last))),
      );

      if (!isAdded) throw new Problem(409, `An organization can have ${MOST_WEBHOOKS} webhooks. Delete one first.`);

      log(viewer, "webhook-added", clean.url);

      return { id, secret };
    },

    update: async (viewer: Viewer, id: string, values: Values) => {
      const { url: before } = await find(viewer, id);
      const clean = readValues(values);

      await database.update(webhook).set(clean).where(eq(webhook.id, id));
      log(viewer, "webhook-changed", clean.url, getName(before) === getName(clean.url) ? undefined : getName(before));
    },

    turn: async (viewer: Viewer, id: string, isOn: boolean) => {
      const { url, isOn: before } = await find(viewer, id);

      if (isOn === before) return;

      await database.update(webhook).set({ isOn }).where(eq(webhook.id, id));
      // Old news would surprise a receiver that comes back after a week.
      if (!isOn) {
        await database
          .update(delivery)
          .set({ status: "failed", answer: null, problem: "Someone turned the webhook off." })
          .where(and(eq(delivery.webhookId, id), inArray(delivery.status, ["waiting", "sending"])));
      }
      log(viewer, isOn ? "webhook-on" : "webhook-off", url);
    },

    /** The old secret signs too for a day, so the receiver can change to the new one without a gap. */
    replaceSecret: async (viewer: Viewer, id: string) => {
      const { url, secret: oldSecret } = await find(viewer, id);
      const secret = createSecret();

      await database
        .update(webhook)
        .set({
          secret: await vault.encrypt(PURPOSE, secret),
          oldSecret,
          oldSecretUntil: new Date(Date.now() + OLD_SECRET_MS),
        })
        .where(eq(webhook.id, id));
      log(viewer, "webhook-secret-replaced", url);

      return { secret };
    },

    remove: async (viewer: Viewer, id: string) => {
      const { url } = await find(viewer, id);

      await database.delete(webhook).where(eq(webhook.id, id));
      log(viewer, "webhook-deleted", url);
    },

    listDeliveries: async (viewer: Viewer, id: string) => {
      await find(viewer, id);

      return (await readDeliveries(id, MOST_DELIVERIES)).map(showDelivery);
    },

    test: async (viewer: Viewer, slug: string, id: string) => {
      await openOn(viewer, id);

      return deliverNow(await add(id, "test", { organization: slug }));
    },

    /** Keeps the id of the message, so a receiver can see that it is the same one. */
    sendAgain: async (viewer: Viewer, id: string, deliveryId: string) => {
      await openOn(viewer, id);

      const which = and(eq(delivery.webhookId, id), eq(delivery.id, deliveryId));

      if ((await database.select({ id: delivery.id }).from(delivery).where(which)).length === 0) {
        throw new Problem(404, "This delivery does not exist any more.");
      }

      await database
        .update(delivery)
        .set({ status: "waiting", attempts: 0, nextAt: new Date() })
        .where(and(which, ne(delivery.status, "sending")));

      return deliverNow(deliveryId);
    },
  };
};

export type Webhooks = ReturnType<typeof createWebhooks>;
