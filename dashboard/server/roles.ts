import { and, asc, eq } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { type Ability, BUILT_IN, canGive, type Role } from "../shared/permissions.ts";
import type { Database } from "./database.ts";
import { isOpen } from "./invitations.ts";
import { type Actor, logOrganization } from "./log.ts";
import { invitation, member, organizationRole, sso, user } from "./schema.ts";

const MOST_ROLES = 50;

export type Viewer = {
  readonly userId: string;
  readonly organizationId: string;
  readonly role: Role;
  readonly actor: Actor;
};

type Values = { readonly name: string; readonly abilities: readonly Ability[] };

/** From the role that can do the most. Only a role that the organization made has an id. */
export const listRoles = (database: Database, organizationId: string): (Role & { readonly id: string | null })[] => [
  ...BUILT_IN.map((role) => ({ id: null, ...role })),
  ...database
    .select({ id: organizationRole.id, name: organizationRole.role, abilities: organizationRole.abilities })
    .from(organizationRole)
    .where(eq(organizationRole.organizationId, organizationId))
    .orderBy(asc(organizationRole.createdAt))
    .all(),
];

/** A role that is gone allows nothing. */
export const findRole = (database: Database, organizationId: string, name: string | null): Role =>
  listRoles(database, organizationId).find((role) => role.name === name) ?? { name: name ?? "", abilities: [] };

/** Without it an admin could remove an owner, or make themselves one. */
export const checkGivable = (viewer: Viewer, role: Role) => {
  if (!canGive(viewer.role, role)) {
    throw new Problem(403, `The role ${role.name} can do more than your own role. Ask an owner.`);
  }
};

/** Reads a role that the viewer is about to give to someone. */
export const checkGiven = (database: Database, viewer: Viewer, name: string) => {
  const role = listRoles(database, viewer.organizationId).find((role) => role.name === name);

  if (!role) throw new Problem(404, "This role does not exist any more.");

  checkGivable(viewer, role);
};

/** An invitation ends when its sender could not send it any more. Otherwise a person could give away a right that they lost, or come back with a link of their own. */
export const cancelLostInvitations = (database: Database, actor: Actor, organizationId?: string) => {
  const open = database
    .select({
      id: invitation.id,
      organizationId: invitation.organizationId,
      email: invitation.email,
      role: invitation.role,
      isBlocked: user.banned,
      serverRole: user.role,
      senderRole: member.role,
    })
    .from(invitation)
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .leftJoin(member, and(eq(member.userId, user.id), eq(member.organizationId, invitation.organizationId)))
    .where(and(organizationId === undefined ? undefined : eq(invitation.organizationId, organizationId), isOpen()))
    .all();

  for (const { id, organizationId, email, role, isBlocked, serverRole, senderRole } of open) {
    const sender = findRole(database, organizationId, serverRole === "admin" ? "owner" : senderRole);

    if (!isBlocked && sender.abilities.includes("invite") && canGive(sender, findRole(database, organizationId, role)))
      continue;

    database.update(invitation).set({ status: "canceled" }).where(eq(invitation.id, id)).run();
    logOrganization(database, {
      organizationId,
      action: "invitation-canceled",
      subject: email,
      detail: role,
      ...actor,
    });
  }
};

const readValues = (database: Database, viewer: Viewer, { name, abilities }: Values, id?: string) => {
  const roles = listRoles(database, viewer.organizationId);
  const clean = name.trim().replaceAll(/\s+/g, " ");

  // Better Auth splits a list of roles at the commas.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} &/()._-]*$/u.test(clean)) {
    throw new Problem(422, "Start the name with a letter or a digit, and leave out commas.");
  }
  if (roles.some((role) => role.id !== id && role.name.toLowerCase() === clean.toLowerCase())) {
    throw new Problem(409, `There is already a role with the name ${clean}.`);
  }
  if (!canGive(viewer.role, { name: clean, abilities })) {
    throw new Problem(403, "A role cannot do more than your own role.");
  }

  return { role: clean, abilities };
};

export const createRole = (database: Database, viewer: Viewer, values: Values) => {
  const { organizationId, actor } = viewer;
  const role = readValues(database, viewer, values);

  if (listRoles(database, organizationId).length >= MOST_ROLES) {
    throw new Problem(409, `An organization can have ${MOST_ROLES} roles. Delete one first.`);
  }

  database
    .insert(organizationRole)
    .values({ id: crypto.randomUUID(), organizationId, ...role })
    .run();
  logOrganization(database, {
    organizationId,
    action: "role-created",
    subject: role.role,
    detail: values.abilities.join(","),
    ...actor,
  });
};

const readOwn = (database: Database, viewer: Viewer, id: string) => {
  const role = listRoles(database, viewer.organizationId).find((role) => role.id === id);

  if (!role) throw new Problem(404, "This role does not exist any more.");

  checkGivable(viewer, role);

  return role;
};

/** The people and the invitations with this role keep it under its new name. */
export const updateRole = (database: Database, viewer: Viewer, id: string, values: Values) => {
  const { organizationId, actor } = viewer;
  const old = readOwn(database, viewer, id);
  const { role: name, abilities } = readValues(database, viewer, values, id);

  database.transaction((transaction) => {
    transaction.update(organizationRole).set({ role: name, abilities }).where(eq(organizationRole.id, id)).run();
    if (name === old.name) return;
    transaction
      .update(member)
      .set({ role: name })
      .where(and(eq(member.organizationId, organizationId), eq(member.role, old.name)))
      .run();
    transaction
      .update(invitation)
      .set({ role: name })
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.role, old.name)))
      .run();
    transaction
      .update(sso)
      .set({ role: name })
      .where(and(eq(sso.organizationId, organizationId), eq(sso.role, old.name)))
      .run();
  });
  logOrganization(database, {
    organizationId,
    action: "role-updated",
    subject: name,
    before: name === old.name ? null : old.name,
    detail: values.abilities.join(","),
    ...actor,
  });
  cancelLostInvitations(database, actor, organizationId);
};

export const deleteRole = (database: Database, viewer: Viewer, id: string) => {
  const { organizationId, actor } = viewer;
  const { name } = readOwn(database, viewer, id);
  const isGiven = database
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, name)))
    .limit(1)
    .get();
  const isOffered = database
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), eq(invitation.role, name), isOpen()))
    .limit(1)
    .get();

  const isDefault = database
    .select({ id: sso.organizationId })
    .from(sso)
    .where(and(eq(sso.organizationId, organizationId), eq(sso.role, name)))
    .get();

  if (isGiven) throw new Problem(409, `Someone still has the role ${name}. Give them another role first.`);
  if (isOffered) throw new Problem(409, `An open invitation is for the role ${name}. Cancel it first.`);
  if (isDefault)
    throw new Problem(409, `New people get the role ${name} with single sign-on. Choose another one first.`);

  database.delete(organizationRole).where(eq(organizationRole.id, id)).run();
  logOrganization(database, { organizationId, action: "role-deleted", subject: name, ...actor });
};
