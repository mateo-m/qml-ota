import { and, eq, gt, lte } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { WRITE } from "../../src/access.js";
import { endOtherAccess, findApp } from "./apps.ts";
import type { Database } from "./database.ts";
import { type Actor, logAccount } from "./log.ts";
import { deviceCode, oauthConsent } from "./schema.ts";

const findWaiting = (database: Database, code: string) => {
  const found = database
    .select({ id: deviceCode.id, clientId: deviceCode.oauthClientId, scope: deviceCode.scope })
    .from(deviceCode)
    .where(and(eq(deviceCode.userCode, code), eq(deviceCode.status, "pending"), gt(deviceCode.expiresAt, new Date())))
    .get();
  const clientId = found?.clientId;
  const app = clientId ? findApp(database, clientId) : undefined;

  if (!found || !clientId || !app) {
    throw new Problem(404, "Someone used this link already, or it is too old. Ask your agent for a new one.");
  }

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
  const decide = (values: Partial<typeof deviceCode.$inferInsert>) =>
    database
      .update(deviceCode)
      .set({ userId, ...values })
      .where(eq(deviceCode.id, id));

  if (access === "none") {
    decide({ status: "denied" }).run();

    return;
  }

  const given = scopes.filter((scope) => scope !== WRITE || access === "change");

  await endOtherAccess(database, clientId, viewer);
  database.transaction((transaction) => {
    // The same computer can ask again, and the last decision counts.
    transaction
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId)))
      .run();
    transaction
      .insert(oauthConsent)
      .values({ id: crypto.randomUUID(), clientId, userId, scopes: given, ssoOrganizationId })
      .run();
    decide({ status: "approved", scope: given.join(" ") }).run();
  });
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
