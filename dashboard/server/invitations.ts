import { and, asc, eq, gt } from "drizzle-orm";

import type { Database } from "./database.ts";
import { invitation, organization, user } from "./schema.ts";

/** Nobody took it or canceled it, and it still has time. */
export const isOpen = () => and(eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()));

export const listInvitations = (database: Database, organizationId: string) =>
  database
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expires: invitation.expiresAt,
    })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), isOpen()))
    .orderBy(asc(invitation.email))
    .all()
    .map(({ role, expires, ...known }) => ({ ...known, role: role ?? "", expires: expires.getTime() }));

export const readInvitation = (database: Database, id: string) => {
  const found = database
    .select({
      organizationId: invitation.organizationId,
      organization: organization.name,
      slug: organization.slug,
      email: invitation.email,
      role: invitation.role,
      userId: user.id,
    })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .leftJoin(user, eq(user.email, invitation.email))
    .where(and(eq(invitation.id, id), isOpen()))
    .get();

  if (!found) return null;

  const { userId, role, ...known } = found;

  return { ...known, role: role ?? "", hasAccount: userId !== null };
};
