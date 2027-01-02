import { and, eq, or } from "drizzle-orm";

import type { Database } from "./database.ts";
import { ssoLink, ssoRemoval } from "./schema.ts";

/** Someone at the provider, or an account here. */
type Person = { readonly email: string; readonly subject?: string };

const isOf = (organizationId: string, { email, subject }: Person) =>
  and(
    eq(ssoRemoval.organizationId, organizationId),
    or(eq(ssoRemoval.email, email), subject === undefined ? undefined : eq(ssoRemoval.subject, subject)),
  );

/** The provider still knows a person whom an admin removed here, and would let them join again. */
export const keepRemovals = (
  database: Database,
  { id, email }: { readonly id: string; readonly email: string },
  organizationIds: readonly string[],
) => {
  const links = database.select().from(ssoLink).where(eq(ssoLink.userId, id)).all();
  const removals = organizationIds.flatMap((organizationId) => [
    { organizationId, email, subject: "" },
    ...links
      .filter((link) => link.organizationId === organizationId)
      .map(({ subject }) => ({ organizationId, email, subject })),
  ]);

  if (removals.length > 0) database.insert(ssoRemoval).values(removals).onConflictDoNothing().run();
};

export const selectRemoval = (database: Database, organizationId: string, person: Person) =>
  database.select({ email: ssoRemoval.email }).from(ssoRemoval).where(isOf(organizationId, person));

/** They are in the organization again. */
export const endRemoval = (database: Database, organizationId: string, person: Person) =>
  database.delete(ssoRemoval).where(isOf(organizationId, person));
