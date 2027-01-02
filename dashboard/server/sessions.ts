import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";

import { endImpersonations } from "./accounts.ts";
import type { Viewer } from "./apps.ts";
import type { Database } from "./database.ts";
import { type Actor, logAccount } from "./log.ts";
import { organization, session } from "./schema.ts";
import { findAdmin } from "./users.ts";
import { describeBrowser } from "./visitor.ts";

type Current = Viewer & { readonly sessionId: string };

/** Someone with a single sign-on sees only what the same way in opened. The rest tells where the person was. */
const isOf = ({ id, ssoOrganizationId }: Viewer) =>
  and(
    eq(session.userId, id),
    gt(session.expiresAt, new Date()),
    ssoOrganizationId === null ? undefined : eq(session.ssoOrganizationId, ssoOrganizationId),
  );

/** A server admin in the account ends their visit themselves. The person only sees it. */
const isOwn = () => isNull(session.impersonatedBy);

/** Better Auth writes all digits of an IPv6 address, and a browser writes the short form. */
const shorten = (address: string) =>
  address.includes(":") ? (URL.parse(`http://[${address}]`)?.hostname.slice(1, -1) ?? address) : address;

export const listSessions = (database: Database, viewer: Current) =>
  database
    .select({
      id: session.id,
      started: session.createdAt,
      address: session.ipAddress,
      userAgent: session.userAgent,
      impersonatedBy: session.impersonatedBy,
      organization: organization.name,
    })
    .from(session)
    .leftJoin(organization, eq(organization.id, session.ssoOrganizationId))
    .where(isOf(viewer))
    .orderBy(desc(session.createdAt))
    .all()
    .map(({ id, started, address, userAgent, impersonatedBy, organization }) => {
      const isPerson = impersonatedBy === null;

      return {
        id,
        started: started.getTime(),
        isCurrent: id === viewer.sessionId,
        organization,
        /** The server admin who uses the account. Where they are is not the business of the person. */
        admin: isPerson ? null : (findAdmin(database, impersonatedBy)?.name ?? "A server admin"),
        browser: isPerson ? describeBrowser(userAgent ?? "") : null,
        address: isPerson && address ? shorten(address) : null,
      };
    })
    .toSorted((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

/** A server admin can have gone on into the account of another person, which has a session of its own. */
const endOpened = (database: Database, { id, ssoOrganizationId }: Viewer) => {
  if (ssoOrganizationId === null) endImpersonations(database, id);
};

export const endSession = (database: Database, viewer: Current, id: string, actor: Actor) => {
  const ended = database
    .delete(session)
    .where(and(isOf(viewer), isOwn(), eq(session.id, id)))
    .returning({ userAgent: session.userAgent })
    .get();

  if (!ended) return;

  endOpened(database, viewer);
  logAccount(database, {
    userId: viewer.id,
    action: "session-ended",
    subject: describeBrowser(ended.userAgent ?? ""),
    ...actor,
  });
};

export const endOtherSessions = (database: Database, viewer: Current, actor: Actor) => {
  const ended = database
    .delete(session)
    .where(and(isOf(viewer), isOwn(), ne(session.id, viewer.sessionId)))
    .returning({ id: session.id })
    .all();

  if (ended.length === 0) return;

  endOpened(database, viewer);
  logAccount(database, { userId: viewer.id, action: "other-sessions-ended", ...actor });
};
