import { and, count, desc, eq, gt, inArray, isNull, lt, notInArray, or } from "drizzle-orm";

import type { Database } from "./database.ts";
import { activity, organization, SERVER_ACTIONS } from "./schema.ts";
import type { Visitor } from "./visitor.ts";

const CHANNEL_ROWS = 30;

const LOG_ROWS = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

const ACCOUNT_LOG_MS = 365 * DAY_MS;

/** Everyone who knows an email address can add these, so they must not fill the disk. */
const MOST_ATTEMPTS_A_DAY = 50;

type Row = typeof activity.$inferInsert;

/** The person who does something, and where they do it. */
export type Actor = {
  readonly person: string;
  readonly email: string;
  /** The name of the account that they use, when it is not their own. */
  readonly actingAs?: string;
  /** The name of the app that does it for them. */
  readonly app?: string;
} & Visitor;

type Shared = Pick<Row, "action" | "subject" | "before" | "detail"> & Partial<Actor>;

const shown = {
  id: activity.id,
  at: activity.at,
  action: activity.action,
  organization: organization.name,
  channel: activity.channel,
  version: activity.version,
  revision: activity.revision,
  subject: activity.subject,
  before: activity.before,
  detail: activity.detail,
  person: activity.person,
  email: activity.email,
  actingAs: activity.actingAs,
  app: activity.app,
  address: activity.address,
  browser: activity.browser,
};

export const findOrganizationId = (database: Database, slug: string) =>
  database.select({ id: organization.id }).from(organization).where(eq(organization.slug, slug)).get()?.id ?? null;

/** The settings can give a channel to another organization later, which must not read the names in this row. */
export const logChannel = (
  database: Database,
  slug: string,
  entry: Pick<Row, "action" | "version" | "revision" | "subject" | "detail"> & {
    readonly channel: string;
  } & Partial<Actor>,
) =>
  database
    .insert(activity)
    .values({ ...entry, organizationId: findOrganizationId(database, slug) })
    .run();

export const logOrganization = (
  database: Database,
  entry: Shared & { readonly organizationId: string; readonly userId?: string },
) => database.insert(activity).values(entry).run();

/** What a server admin did. `userId` is the account that it was done to. */
export const logServer = (
  database: Database,
  entry: Shared & { readonly action: (typeof SERVER_ACTIONS)[number]; readonly userId?: string },
) => database.insert(activity).values(entry).run();

export const logAccount = (database: Database, entry: Shared & { readonly userId: string }) => {
  const onlyAccount = and(
    isNull(activity.channel),
    isNull(activity.organizationId),
    notInArray(activity.action, [...SERVER_ACTIONS]),
  );

  database
    .delete(activity)
    .where(and(onlyAccount, or(isNull(activity.userId), lt(activity.at, Date.now() - ACCOUNT_LOG_MS))))
    .run();

  if (entry.person === undefined) {
    const same = and(eq(activity.userId, entry.userId), eq(activity.action, entry.action));
    const today = database
      .select({ rows: count() })
      .from(activity)
      .where(and(same, gt(activity.at, Date.now() - DAY_MS)))
      .get();

    if ((today?.rows ?? 0) >= MOST_ATTEMPTS_A_DAY) return;
  }

  database.insert(activity).values(entry).run();
};

const channelShown = {
  id: activity.id,
  at: activity.at,
  action: activity.action,
  version: activity.version,
  revision: activity.revision,
  subject: activity.subject,
  detail: activity.detail,
  person: activity.person,
  app: activity.app,
};

export const listActivity = (database: Database, slug: string, channel: string) =>
  database
    .select(channelShown)
    .from(activity)
    .innerJoin(organization, eq(organization.id, activity.organizationId))
    .where(and(eq(activity.channel, channel), eq(organization.slug, slug)))
    .orderBy(desc(activity.id))
    .limit(CHANNEL_ROWS)
    .all();

const LIVE = ["live", "off", "changed"] as const;

const readLast = (database: Database, channel: string, actions: readonly Row["action"][]) =>
  database
    .select(channelShown)
    .from(activity)
    .where(and(eq(activity.channel, channel), inArray(activity.action, [...actions])))
    .orderBy(desc(activity.id))
    .limit(1)
    .get();

/** The last known answer to "which version is live". */
export const readLastLive = (database: Database, channel: string) => readLast(database, channel, LIVE);

/** The last known rollout. A change of the live version ends it. */
export const readLastRollout = (database: Database, channel: string) => {
  const last = readLast(database, channel, [...LIVE, "rollout", "rollout-stopped"]);

  return last?.action === "rollout" ? last : null;
};

/** The next older page starts after `next`. On the last page it is `null`. */
const toPage = <Entry extends { readonly id: number }>(rows: readonly Entry[]) => ({
  entries: rows.slice(0, LOG_ROWS),
  next: rows.length > LOG_ROWS ? (rows[LOG_ROWS - 1]?.id ?? null) : null,
});

const isOlder = (before: number | undefined) => (before === undefined ? undefined : lt(activity.id, before));

export const listOrganizationLog = (database: Database, id: string, before?: number) =>
  toPage(
    database
      .select(shown)
      .from(activity)
      .leftJoin(organization, eq(organization.id, activity.organizationId))
      .where(and(eq(activity.organizationId, id), isOlder(before)))
      .orderBy(desc(activity.id))
      .limit(LOG_ROWS + 1)
      .all(),
  );

export const listServerLog = (database: Database, before?: number) =>
  toPage(
    database
      .select(shown)
      .from(activity)
      .leftJoin(organization, eq(organization.id, activity.organizationId))
      .where(and(inArray(activity.action, [...SERVER_ACTIONS]), isOlder(before)))
      .orderBy(desc(activity.id))
      .limit(LOG_ROWS + 1)
      .all(),
  );

export const listAccountLog = (
  database: Database,
  user: { readonly id: string; readonly email: string },
  before?: number,
) =>
  toPage(
    database
      .select(shown)
      .from(activity)
      .leftJoin(organization, eq(organization.id, activity.organizationId))
      .where(and(eq(activity.userId, user.id), isOlder(before)))
      .orderBy(desc(activity.id))
      .limit(LOG_ROWS + 1)
      .all()
      // Where an admin was when they changed the role is not the business of the other person.
      .map((row) => (row.email === null || row.email === user.email ? row : { ...row, address: null, browser: null })),
  );
