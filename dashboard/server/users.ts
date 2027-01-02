import { eq, max } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { endImpersonations, turnOffTwoSteps } from "./accounts.ts";
import type { Auth } from "./auth.ts";
import type { Database } from "./database.ts";
import { type Actor, logServer } from "./log.ts";
import { compareNames } from "./organizations.ts";
import { keepRemovals } from "./removals.ts";
import { cancelLostInvitations } from "./roles.ts";
import { activity, member, organization, picture, session, user, verification } from "./schema.ts";

const LINK_MS = 60 * 60 * 1000;

/** The server admin who asks. */
export type Admin = { readonly userId: string; readonly actor: Actor; readonly headers: Headers };

export const hasAdmins = (database: Database) =>
  database.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1).get() !== undefined;

/** Without an actor it was done on the server, or with its setup link. */
export const makeAdmin = (database: Database, userId: string, actor?: Actor) => {
  const email = database.transaction((transaction) => {
    // Someone may still hold a password link from before, which would now open the whole server.
    transaction.delete(verification).where(eq(verification.value, userId)).run();

    return transaction
      .update(user)
      .set({ role: "admin" })
      .where(eq(user.id, userId))
      .returning({ email: user.email })
      .get()?.email;
  });

  logServer(database, { userId, action: "admin-added", subject: email ?? null, ...actor });
};

/** Gives nothing for a person who is not a server admin any more, or who is blocked. */
export const findAdmin = (database: Database, id: string) => {
  const found = database
    .select({ name: user.name, email: user.email, role: user.role, isBlocked: user.banned })
    .from(user)
    .where(eq(user.id, id))
    .get();

  return found?.role === "admin" && !found.isBlocked ? { name: found.name, email: found.email } : null;
};

export const listUsers = (database: Database, viewerId: string) => {
  const memberships = database
    .select({ userId: member.userId, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .all()
    .sort(compareNames);
  const signIns = new Map(
    database
      .select({ userId: activity.userId, at: max(activity.at) })
      .from(activity)
      .where(eq(activity.action, "signed-in"))
      .groupBy(activity.userId)
      .all()
      .map(({ userId, at }) => [userId, at]),
  );

  return database
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      picture: picture.id,
      role: user.role,
      isBlocked: user.banned,
      hasTwoSteps: user.twoFactorEnabled,
    })
    .from(user)
    .leftJoin(picture, eq(picture.userId, user.id))
    .all()
    .sort(compareNames)
    .map(({ role, isBlocked, ...known }) => ({
      ...known,
      isYou: known.id === viewerId,
      isAdmin: role === "admin",
      isBlocked: isBlocked === true,
      signedIn: signIns.get(known.id) ?? null,
      organizations: memberships.filter(({ userId }) => userId === known.id).map(({ name }) => name),
    }));
};

/** What a server admin can do with the account of another person. */
export const createUsers = (auth: Auth, database: Database, url: string) => {
  /** A server admin can always see what another one did, so nobody gets into the account of one. */
  const readOther = (admin: Admin, id: string, isOpened = false) => {
    // Two admins who remove each other at the same moment would leave the server without one.
    if (!findAdmin(database, admin.userId)) throw new Problem(403, "Only a server admin can do this.");

    const found = database
      .select({ name: user.name, email: user.email, role: user.role })
      .from(user)
      .where(eq(user.id, id))
      .get();

    if (!found) throw new Problem(404, "This account does not exist any more.");
    if (id === admin.userId) throw new Problem(409, "You cannot do this with your own account.");
    if (isOpened && found.role === "admin") {
      throw new Problem(409, `${found.name} is a server admin. Take that away from them first.`);
    }

    return found;
  };

  const log = (
    { actor }: Admin,
    userId: string,
    action: Parameters<typeof logServer>[1]["action"],
    { email }: { readonly email: string },
  ) => logServer(database, { userId, action, subject: email, ...actor });

  return {
    /** Answers with the cookies of the new session. */
    impersonate: async (admin: Admin, id: string) => {
      const other = readOther(admin, id, true);
      const { headers } = await auth.api.impersonateUser({
        body: { userId: id },
        headers: admin.headers,
        returnHeaders: true,
      });

      log(admin, id, "impersonated", other);

      return headers.getSetCookie();
    },

    makeAdmin: (admin: Admin, id: string) => {
      if (readOther(admin, id).role !== "admin") makeAdmin(database, id, admin.actor);
    },

    removeAdmin: (admin: Admin, id: string) => {
      const other = readOther(admin, id);

      if (other.role !== "admin") return;
      if (!database.select({ id: member.id }).from(member).where(eq(member.userId, id)).limit(1).get()) {
        throw new Problem(
          409,
          `${other.name} is in no organization. Invite them to one first, or delete their account.`,
        );
      }

      database.update(user).set({ role: "user" }).where(eq(user.id, id)).run();
      endImpersonations(database, id);
      log(admin, id, "admin-removed", other);
      cancelLostInvitations(database, admin.actor);
    },

    block: (admin: Admin, id: string) => {
      const other = readOther(admin, id);

      database.transaction((transaction) => {
        transaction.update(user).set({ banned: true }).where(eq(user.id, id)).run();
        transaction.delete(session).where(eq(session.userId, id)).run();
      });
      endImpersonations(database, id);
      log(admin, id, "blocked", other);
      cancelLostInvitations(database, admin.actor);
    },

    unblock: (admin: Admin, id: string) => {
      const other = readOther(admin, id);

      database.update(user).set({ banned: false }).where(eq(user.id, id)).run();
      log(admin, id, "unblocked", other);
    },

    /** The same link that the server writes in its log for a lost password. */
    createPasswordLink: (admin: Admin, id: string) => {
      const other = readOther(admin, id, true);
      const token = crypto.randomUUID();

      // Better Auth would write this later, and the person could be a server admin by then.
      database
        .insert(verification)
        .values({
          id: crypto.randomUUID(),
          identifier: `reset-password:${token}`,
          value: id,
          expiresAt: new Date(Date.now() + LINK_MS),
        })
        .run();
      log(admin, id, "password-link-created", other);

      return { link: `${url}/?reset=${token}` };
    },

    turnOffTwoSteps: (admin: Admin, id: string) => {
      readOther(admin, id, true);
      turnOffTwoSteps(database, id, admin.actor);
    },

    remove: (admin: Admin, id: string) => {
      const other = readOther(admin, id);

      database.transaction(() => {
        const places = database.select({ id: member.organizationId }).from(member).where(eq(member.userId, id)).all();

        keepRemovals(
          database,
          { id, email: other.email },
          places.map(({ id }) => id),
        );
        database.delete(user).where(eq(user.id, id)).run();
      });
      logServer(database, { action: "account-deleted", subject: other.email, ...admin.actor });
    },
  };
};
