import { and, count, eq } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import type { Database } from "./database.ts";
import { isOpen, readInvitation } from "./invitations.ts";
import { logOrganization } from "./log.ts";
import { findMember, hasPeople, removeUsersWithoutOrganization } from "./organizations.ts";
import { keepRemovals } from "./removals.ts";
import { cancelLostInvitations, checkGivable, checkGiven, findRole, type Viewer } from "./roles.ts";
import { invitation, member, user } from "./schema.ts";

// Better Auth changes the people of an organization only for its members, and a server admin does not have to be one.

const INVITATION_MS = 7 * 24 * 60 * 60 * 1000;

const readMember = (database: Database, viewer: Viewer, id: string) => {
  const found = findMember(database, viewer.organizationId, id);

  if (!found) throw new Problem(404, "This person is not in the organization any more.");

  checkGivable(viewer, findRole(database, viewer.organizationId, found.role));

  return found;
};

const checkOtherOwner = (database: Database, organizationId: string) => {
  const owners = database
    .select({ rows: count() })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "owner")))
    .get();

  if ((owners?.rows ?? 0) <= 1) {
    throw new Problem(409, "An organization needs an owner. Give this role to another person first.");
  }
};

export const invite = (
  database: Database,
  viewer: Viewer,
  { email, role }: { readonly email: string; readonly role: string },
) => {
  const { organizationId, actor } = viewer;
  const address = email.toLowerCase();

  checkGiven(database, viewer, role);
  if (role !== "owner" && !hasPeople(database, organizationId)) {
    throw new Problem(409, "Nobody is in this organization yet. Invite its owner first.");
  }

  const known = database
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), eq(user.email, address)))
    .get();
  const open = database
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), eq(invitation.email, address), isOpen()))
    .get();

  if (known) throw new Problem(409, "This person is already in the organization.");
  if (open) throw new Problem(409, "This person already has an open invitation. Copy its link, or cancel it first.");

  const id = crypto.randomUUID();

  database
    .insert(invitation)
    .values({
      id,
      organizationId,
      email: address,
      role,
      expiresAt: new Date(Date.now() + INVITATION_MS),
      inviterId: viewer.userId,
    })
    .run();
  logOrganization(database, { organizationId, action: "invited", subject: address, detail: role, ...actor });

  return { id };
};

export const cancelInvitation = (database: Database, viewer: Viewer, id: string) => {
  const { organizationId, actor } = viewer;
  const found = readInvitation(database, id);

  if (found?.organizationId !== organizationId) throw new Problem(404, "This invitation is not open any more.");

  checkGivable(viewer, findRole(database, organizationId, found.role));
  database.update(invitation).set({ status: "canceled" }).where(eq(invitation.id, id)).run();
  logOrganization(database, {
    organizationId,
    action: "invitation-canceled",
    subject: found.email,
    detail: found.role,
    ...actor,
  });
};

export const changeRole = (database: Database, viewer: Viewer, id: string, role: string) => {
  const { organizationId, actor } = viewer;
  const found = readMember(database, viewer, id);

  checkGiven(database, viewer, role);
  if (role === found.role) return;
  if (found.role === "owner") checkOtherOwner(database, organizationId);

  database.update(member).set({ role }).where(eq(member.id, id)).run();
  logOrganization(database, {
    organizationId,
    userId: found.userId,
    action: "role-changed",
    subject: found.email,
    before: found.role,
    detail: role,
    ...actor,
  });
  cancelLostInvitations(database, actor, organizationId);
};

export const removeMember = (database: Database, viewer: Viewer, id: string) => {
  const { organizationId, actor } = viewer;
  const found = readMember(database, viewer, id);

  if (found.role === "owner") checkOtherOwner(database, organizationId);

  database.transaction(() => {
    keepRemovals(database, { id: found.userId, email: found.email }, [organizationId]);
    database.delete(member).where(eq(member.id, id)).run();
  });
  cancelLostInvitations(database, actor, organizationId);

  const isGone = removeUsersWithoutOrganization(database, [found.userId]).length > 0;

  logOrganization(database, {
    organizationId,
    ...(!isGone && { userId: found.userId }),
    action: "removed",
    subject: found.email,
    detail: found.role,
    ...actor,
  });
};
