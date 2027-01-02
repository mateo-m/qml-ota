import { and, desc, eq, lte, notExists } from "drizzle-orm";

import { WRITE } from "../shared/scopes.ts";
import type { Database } from "./database.ts";
import { type Actor, logAccount } from "./log.ts";
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken, user } from "./schema.ts";

/** Everyone can add an app, so the ones that nobody uses must not fill the disk. */
const MOST_UNUSED = 1000;

/** The app gives its own name, so it can be any text. */
const getName = (name: string | null) => name?.trim() || "An app without a name";

export const findApp = (database: Database, clientId: string) => {
  const found = database
    .select({ name: oauthClient.name })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .get();

  return found && { name: getName(found.name) };
};

export const listApps = (database: Database, userId: string) =>
  database
    .select({
      id: oauthConsent.id,
      name: oauthClient.name,
      scopes: oauthConsent.scopes,
      connected: oauthConsent.updatedAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.updatedAt))
    .all()
    .map(({ id, name, scopes, connected }) => ({
      id,
      name: getName(name),
      canChange: scopes.includes(WRITE),
      connected: connected.getTime(),
    }));

/** The person that an app works for, as long as they keep it connected and nobody blocks them. */
export const findConnection = (database: Database, clientId: string, userId: string) => {
  const found = database
    .select({
      app: oauthClient.name,
      scopes: oauthConsent.scopes,
      person: user.name,
      email: user.email,
      role: user.role,
      isBlocked: user.banned,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId)))
    .get();

  if (!found || found.isBlocked) return null;

  const { app, scopes, person, email, role } = found;

  return { user: { id: userId, isAdmin: role === "admin" }, person, email, app: getName(app), scopes };
};

const disconnect = (database: Database, userId: string, clientId?: string) =>
  database.transaction((transaction) => {
    for (const table of [oauthAccessToken, oauthRefreshToken, oauthConsent]) {
      transaction
        .delete(table)
        .where(and(eq(table.userId, userId), clientId === undefined ? undefined : eq(table.clientId, clientId)))
        .run();
    }
  });

/** Someone who knew the old password can have connected an app. */
export const disconnectApps = (database: Database, userId: string) => disconnect(database, userId);

export const disconnectApp = (database: Database, userId: string, id: string, actor: Actor) => {
  const found = database
    .select({ clientId: oauthConsent.clientId, name: oauthClient.name })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(and(eq(oauthConsent.id, id), eq(oauthConsent.userId, userId)))
    .get();

  if (!found) return;

  disconnect(database, userId, found.clientId);
  logAccount(database, { userId, action: "app-disconnected", subject: getName(found.name), ...actor });
};

export const removeUnusedApps = (database: Database) => {
  const isUnused = notExists(
    database.select({ id: oauthConsent.id }).from(oauthConsent).where(eq(oauthConsent.clientId, oauthClient.clientId)),
  );
  const extra = database
    .select({ createdAt: oauthClient.createdAt })
    .from(oauthClient)
    .where(isUnused)
    .orderBy(desc(oauthClient.createdAt))
    .limit(1)
    .offset(MOST_UNUSED)
    .get();

  if (extra)
    database
      .delete(oauthClient)
      .where(and(isUnused, lte(oauthClient.createdAt, extra.createdAt)))
      .run();
};
