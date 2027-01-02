import { and, eq, inArray, ne, or } from "drizzle-orm";

import type { Database } from "./database.ts";
import { ssoLink, ssoRemoval } from "./schema.ts";

/** Someone at the provider, or an account here. They can have one address there and another one here. */
type Person = { readonly emails: readonly string[]; readonly subject?: string };

const isOf = (organizationId: string, { emails, subject }: Person) =>
  and(
    eq(ssoRemoval.organizationId, organizationId),
    or(
      inArray(ssoRemoval.email, emails),
      inArray(ssoRemoval.providerEmail, emails),
      subject === undefined ? undefined : eq(ssoRemoval.subject, subject),
    ),
  );

/** The provider still knows a person whom an admin removed here, and would let them join again. */
export const keepRemovals = (
  database: Database,
  { id, email }: { readonly id: string; readonly email: string },
  organizationIds: readonly string[],
) => {
  const links = database.select().from(ssoLink).where(eq(ssoLink.userId, id)).all();
  const removals = organizationIds.flatMap((organizationId) => [
    { organizationId, email },
    ...links
      .filter((link) => link.organizationId === organizationId)
      .flatMap(({ subject, email: providerEmail }) => [
        { organizationId, email, subject },
        { organizationId, email, providerEmail },
      ]),
  ]);

  if (removals.length > 0) database.insert(ssoRemoval).values(removals).onConflictDoNothing().run();
};

export const selectRemoval = (database: Database, organizationId: string, person: Person) =>
  database.select({ email: ssoRemoval.email }).from(ssoRemoval).where(isOf(organizationId, person));

/** They are in the organization again. */
export const endRemoval = (database: Database, organizationId: string, person: Person) =>
  database.delete(ssoRemoval).where(isOf(organizationId, person));

/** Another provider can give the same name to another person. The addresses stay. */
export const forgetSubjects = (database: Database, organizationId: string) =>
  database.delete(ssoRemoval).where(and(eq(ssoRemoval.organizationId, organizationId), ne(ssoRemoval.subject, "")));
