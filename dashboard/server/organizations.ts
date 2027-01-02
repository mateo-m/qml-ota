import { and, asc, count, eq, inArray, isNotNull, isNull, ne, notExists, or } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { BUILT_IN, canGive, type Role } from "../shared/permissions.ts";
import { endSso } from "./apps.ts";
import type { Database } from "./database.ts";
import { listInvitations } from "./invitations.ts";
import { type Actor, logOrganization, logServer } from "./log.ts";
import { findRole, listRoles, type Viewer } from "./roles.ts";
import { member, organization, picture, sso, user } from "./schema.ts";

export const addOrganizations = (database: Database, names: readonly string[]) => {
  for (const name of names) {
    database.insert(organization).values({ id: crypto.randomUUID(), name, slug: name }).onConflictDoNothing().run();
  }
};

type Named = { readonly name: string };

/** SQLite would put every capital letter before the small ones. */
export const compareNames = (one: Named, other: Named) => one.name.localeCompare(other.name, "en");

/** An organization from the settings that nobody has joined yet. */
export const listUnowned = (database: Database) =>
  database
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .leftJoin(member, eq(member.organizationId, organization.id))
    .where(isNull(member.id))
    .orderBy(asc(organization.name))
    .all();

const shown = { id: organization.id, slug: organization.slug, name: organization.name, picture: picture.id };

const listMemberships = (database: Database, userId: string) =>
  database
    .select({ ...shown, role: member.role, isRequired: sso.isRequired })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .leftJoin(picture, eq(picture.organizationId, organization.id))
    .leftJoin(sso, and(eq(sso.organizationId, organization.id), isNotNull(sso.provedDomain)))
    .where(eq(member.userId, userId))
    .all()
    .sort(compareNames)
    .map(({ role, isRequired, ...known }) => ({
      ...known,
      role: findRole(database, known.id, role),
      // The owners can always get in, so that a broken provider locks nobody out for good.
      isLocked: isRequired === true && role !== "owner",
    }));

/** How a person got in decides what they can open. */
export type Opened = {
  readonly id: string;
  readonly isAdmin: boolean;
  /** The organization whose single sign-on they used. */
  readonly ssoOrganizationId: string | null;
  /** Whether a server admin uses the account. */
  readonly impersonator?: object | null;
};

/** The organizations that a person can open. A server admin is like an owner of each one. */
export const listAccess = (database: Database, { id, isAdmin, ssoOrganizationId, impersonator }: Opened) => {
  if (isAdmin) return listOrganizations(database).map(({ people: _, ...known }) => ({ ...known, role: BUILT_IN[0] }));

  const isOpen = ({ id, isLocked }: { readonly id: string; readonly isLocked: boolean }) =>
    // The owners of an organization decide who its provider says a person is, so that opens nothing else.
    ssoOrganizationId === null ? !isLocked || Boolean(impersonator) : id === ssoOrganizationId;

  return listMemberships(database, id)
    .filter(isOpen)
    .map(({ isLocked: _, ...known }) => known);
};

/** The organizations of a person that only open with single sign-on. */
export const listLocked = (database: Database, user: Opened) =>
  user.isAdmin || user.ssoOrganizationId !== null || user.impersonator
    ? []
    : listMemberships(database, user.id)
        .filter(({ isLocked }) => isLocked)
        .map(({ id, slug, name, picture }) => ({ id, slug, name, picture }));

/** Whether nobody else has a say in this account. */
export const isOnlyIn = (database: Database, userId: string, organizationId: string) =>
  database
    .select({ id: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .all()
    .every(({ id }) => id === organizationId);

export const listOrganizations = (database: Database) =>
  database
    .select({ ...shown, people: count(member.id) })
    .from(organization)
    .leftJoin(picture, eq(picture.organizationId, organization.id))
    .leftJoin(member, eq(member.organizationId, organization.id))
    .groupBy(organization.id)
    .all()
    .sort(compareNames);

export const listPeople = (
  database: Database,
  organizationId: string,
  viewer: { readonly role: Role; readonly userId: string },
) => {
  const roles = listRoles(database, organizationId);

  return {
    roles,
    members: database
      .select({
        id: member.id,
        userId: user.id,
        name: user.name,
        email: user.email,
        picture: picture.id,
        role: member.role,
        joined: member.createdAt,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .leftJoin(picture, eq(picture.userId, user.id))
      .where(eq(member.organizationId, organizationId))
      .all()
      .sort(compareNames)
      .map(({ userId, joined, ...known }) => ({
        ...known,
        joined: joined.getTime(),
        isYou: userId === viewer.userId,
      })),
    // The id of an invitation is enough to take its role, so nobody sees one that they could not send.
    invitations: viewer.role.abilities.includes("invite")
      ? listInvitations(database, organizationId).filter((invitation) =>
          roles.some((role) => role.name === invitation.role && canGive(viewer.role, role)),
        )
      : [],
  };
};

export const hasPeople = (database: Database, organizationId: string) =>
  database.select({ id: member.id }).from(member).where(eq(member.organizationId, organizationId)).limit(1).get() !==
  undefined;

export const findMember = (database: Database, organizationId: string, id: string) =>
  database
    .select({ userId: user.id, email: user.email, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), eq(member.id, id)))
    .get();

/** Every account belongs to an organization, so an account goes away with its last one. A server admin stays. */
export const removeUsersWithoutOrganization = (database: Database, userIds?: readonly string[]) =>
  database
    .delete(user)
    .where(
      and(
        userIds && inArray(user.id, userIds),
        or(isNull(user.role), ne(user.role, "admin")),
        notExists(database.select({ id: member.id }).from(member).where(eq(member.userId, user.id))),
      ),
    )
    .returning({ id: user.id })
    .all();

const cleanName = (name: string) => name.trim().replaceAll(/\s+/g, " ");

/** The name for `CHANNELS` and for addresses, which never changes. */
const findFreeSlug = (database: Database, name: string) => {
  const slug =
    name
      .normalize("NFKD")
      .replaceAll(/\p{M}/gu, "")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")
      .replaceAll(/^-|-$/g, "") || "organization";
  const taken = new Set(listOrganizations(database).map(({ slug }) => slug));
  let free = slug;

  for (let number = 2; taken.has(free); number++) free = `${slug}-${number}`;

  return free;
};

export const createOrganization = (database: Database, actor: Actor, name: string) => {
  const clean = cleanName(name);
  const slug = findFreeSlug(database, clean);

  database.insert(organization).values({ id: crypto.randomUUID(), name: clean, slug }).run();
  logServer(database, { action: "organization-created", subject: clean, ...actor });

  return { slug };
};

export const renameOrganization = (database: Database, { organizationId, actor }: Viewer, name: string) => {
  const clean = cleanName(name);
  const known = eq(organization.id, organizationId);
  const before = database.select({ name: organization.name }).from(organization).where(known).get()?.name ?? null;

  if (clean === before) return;

  database.update(organization).set({ name: clean }).where(known).run();
  logOrganization(database, { organizationId, action: "organization-renamed", subject: clean, before, ...actor });
};

/** The people who are in no other organization lose their account too. */
export const deleteOrganization = (database: Database, actor: Actor, slug: string) => {
  const found = database
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .where(eq(organization.slug, slug))
    .get();

  if (!found) throw new Problem(404, "This organization does not exist any more.");

  // Another person without an organization can be in the middle of a sign-up.
  const people = database
    .select({ id: member.userId })
    .from(member)
    .where(eq(member.organizationId, found.id))
    .all()
    .map(({ id }) => id);

  database.transaction(() => {
    // Someone who is in another organization too keeps their account, but not what the provider of this one opened.
    for (const statement of endSso(database, found.id)) statement.run();
    database.delete(organization).where(eq(organization.id, found.id)).run();
    removeUsersWithoutOrganization(database, people);
  });
  logServer(database, { action: "organization-deleted", subject: found.name, ...actor });
};
