import { getAuthenticatorName } from "@better-auth/passkey";
import { asc, eq } from "drizzle-orm";

import type { Database } from "./database.ts";
import { type Actor, logServer } from "./log.ts";
import { passkey, session, twoFactor, user } from "./schema.ts";

export const listPasskeys = (database: Database, userId: string) =>
  database
    .select({ id: passkey.id, name: passkey.name, aaguid: passkey.aaguid, added: passkey.createdAt })
    .from(passkey)
    .where(eq(passkey.userId, userId))
    .orderBy(asc(passkey.createdAt))
    .all()
    .map(({ id, name, aaguid, added }) => ({
      id,
      name: name ?? getAuthenticatorName(aaguid) ?? "Passkey",
      added: added?.getTime() ?? null,
    }));

export const findUserId = (database: Database, email: string) =>
  database.select({ id: user.id }).from(user).where(eq(user.email, email.toLowerCase())).get()?.id;

/** A new password signs a server admin out everywhere, and that includes the accounts of other people. */
export const endImpersonations = (database: Database, adminId: string) =>
  database.delete(session).where(eq(session.impersonatedBy, adminId)).run();

/** For a person who lost their phone and their backup codes. They still need their password. */
export const turnOffTwoSteps = (database: Database, userId: string, actor?: Actor) => {
  const email = database.transaction((transaction) => {
    transaction.delete(twoFactor).where(eq(twoFactor.userId, userId)).run();

    return transaction
      .update(user)
      .set({ twoFactorEnabled: false })
      .where(eq(user.id, userId))
      .returning({ email: user.email })
      .get()?.email;
  });

  logServer(database, { userId, action: "two-steps-removed", subject: email ?? null, ...actor });
};
