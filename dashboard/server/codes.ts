import { and, eq, gt, lte } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { WRITE } from "../../src/access.js";
import { endOtherAccess, findApp, hasSameRights, selectSameReach } from "./apps.ts";
import { type Database, runTogether } from "./database.ts";
import { type Actor, logAccount } from "./log.ts";
import { deviceCode, oauthConsent } from "./schema.ts";

const createTooLate = () =>
  new Problem(404, "Someone used this link already, or it is too old. Ask your agent for a new one.");

const selectWaiting = (database: Database, code: string) =>
  database
    .select({ id: deviceCode.id, clientId: deviceCode.oauthClientId, scope: deviceCode.scope })
    .from(deviceCode)
    .where(and(eq(deviceCode.userCode, code), eq(deviceCode.status, "pending"), gt(deviceCode.expiresAt, new Date())));

const findWaiting = (database: Database, code: string) => {
  const found = selectWaiting(database, code).get();
  const clientId = found?.clientId;
  const app = clientId ? findApp(database, clientId) : undefined;

  if (!found || !clientId || !app) throw createTooLate();

  return { id: found.id, clientId, name: app.name, scopes: found.scope?.split(" ") ?? [] };
};

/** The app behind a link. It runs on a computer that cannot open the page for the person. */
export const findCode = (database: Database, code: string) => {
  const { name, scopes } = findWaiting(database, code);

  return { name, canChange: scopes.includes(WRITE) };
};

export type Access = "change" | "read" | "none";

export const answerCode = async (
  database: Database,
  code: string,
  access: Access,
  viewer: { readonly id: string; readonly ssoOrganizationId: string | null },
  actor: Actor,
) => {
  const { id: userId, ssoOrganizationId } = viewer;
  const { id, clientId, name, scopes } = findWaiting(database, code);
  /** Two people can answer one link at the same moment, and only the first answer counts. */
  const decide = async (
    values: Partial<typeof deviceCode.$inferInsert>,
    first: Parameters<typeof runTogether>[1] = [],
  ) => {
    const decision = database
      .update(deviceCode)
      .set({ userId, ...values })
      .where(eq(deviceCode.id, id));

    if (!(await runTogether(database, [...first, decision], selectWaiting(database, code)))) throw createTooLate();
  };

  if (access === "none") {
    await decide({ status: "denied" });

    return;
  }

  const given = scopes.filter((scope) => scope !== WRITE || access === "change");
  const before = selectSameReach(database, clientId, viewer).get();
  // With the same reach it stays the same connection, so what the app has already keeps working.
  const known = hasSameRights(before, { scopes: given }) ? before : undefined;

  await decide({ status: "approved", scope: given.join(" ") }, [
    ...endOtherAccess(database, clientId, viewer, { isSameReach: known !== undefined }),
    // The same computer can ask again, and the last decision counts.
    database.delete(oauthConsent).where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId))),
    database
      .insert(oauthConsent)
      .values({ id: known?.id ?? crypto.randomUUID(), clientId, userId, scopes: given, ssoOrganizationId }),
  ]);
  logAccount(database, {
    userId,
    action: "app-connected",
    subject: name,
    detail: given.includes(WRITE) ? "change" : "read",
    ...actor,
  });
};

export const removeOldCodes = (database: Database) =>
  database.delete(deviceCode).where(lte(deviceCode.expiresAt, new Date())).run();
