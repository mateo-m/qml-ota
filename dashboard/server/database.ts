import { join } from "node:path";

import { and, count, eq, gte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import * as schema from "./schema.ts";

const { reports } = schema;

/** Everyone can send a report, so invented version numbers must not fill the disk. The real ones always count. */
const MOST_COUNTS_A_DAY = 200;

export const getDay = (date: Date) => date.toISOString().slice(0, 10);

export const openDatabase = (path: string) => {
  const database = drizzle(path, { schema });

  // eslint-disable-next-line local/no-raw-sql -- Drizzle has no helper for the settings of SQLite.
  database.run("PRAGMA journal_mode = WAL");
  // eslint-disable-next-line local/no-raw-sql -- Drizzle has no helper for the settings of SQLite.
  database.run("PRAGMA foreign_keys = ON");
  migrate(database, { migrationsFolder: join(import.meta.dir, "..", "migrations") });

  return database;
};

export type Database = ReturnType<typeof openDatabase>;

/**
 * Runs all statements or none. They go out together, as D1 takes them, so none can use the answer of another.
 * With a condition they run only when that query finds a row at the same moment. Answers whether they ran.
 */
export const runTogether = async (
  database: Database,
  statements: readonly { readonly run: () => unknown }[],
  condition?: { readonly all: () => readonly unknown[] },
) =>
  database.transaction(() => {
    if (condition?.all().length === 0) return false;
    for (const statement of statements) statement.run();

    return true;
  });

type Report = Pick<typeof reports.$inferInsert, "channel" | "version" | "outcome">;

const isToday = ({ channel }: Pick<Report, "channel">) =>
  and(eq(reports.channel, channel), eq(reports.day, getDay(new Date())));

const isSameToday = (report: Report) =>
  and(isToday(report), eq(reports.version, report.version), eq(reports.outcome, report.outcome));

/** Answers whether it counts. */
export const countReport = (database: Database, report: Report, isReal: boolean) =>
  database.transaction((transaction) => {
    const known = isSameToday(report);
    const row = transaction.select({ devices: reports.devices }).from(reports).where(known).get();

    if (row) {
      transaction
        .update(reports)
        .set({ devices: row.devices + 1 })
        .where(known)
        .run();

      return true;
    }

    const counts = transaction.select({ rows: count() }).from(reports).where(isToday(report)).get();

    if (!isReal && (counts?.rows ?? 0) >= MOST_COUNTS_A_DAY) return false;

    transaction
      .insert(reports)
      .values({ ...report, day: getDay(new Date()), devices: 1 })
      .run();

    return true;
  });

/** Answers `true` once a day for each version, so that only the first failure is news. */
export const takeNews = (database: Database, report: Report) =>
  database
    .update(reports)
    .set({ isTold: true })
    .where(and(isSameToday(report), eq(reports.isTold, false)))
    .returning({ version: reports.version })
    .all().length > 0;

export const listCounts = (database: Database, channel: string, firstDay: string) =>
  database
    .select({
      day: reports.day,
      version: reports.version,
      outcome: reports.outcome,
      devices: reports.devices,
    })
    .from(reports)
    .where(and(eq(reports.channel, channel), gte(reports.day, firstDay)))
    .orderBy(reports.day)
    .all();
