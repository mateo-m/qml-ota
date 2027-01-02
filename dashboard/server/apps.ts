import { and, desc, eq, exists, inArray, isNotNull, isNull, like, lte, ne, notExists, notLike, or } from "drizzle-orm";

import { WRITE } from "../../src/access.js";
import type { Database } from "./database.ts";
import { type Actor, logAccount } from "./log.ts";
import {
  deviceCode,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  session,
  ssoLink,
  user,
  verification,
} from "./schema.ts";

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

/** Someone with a single sign-on manages only the apps that they connected with it. */
type Viewer = { readonly id: string; readonly ssoOrganizationId: string | null };

const isOf = ({ id, ssoOrganizationId }: Viewer) =>
  and(
    eq(oauthConsent.userId, id),
    ssoOrganizationId === null ? undefined : eq(oauthConsent.ssoOrganizationId, ssoOrganizationId),
  );

export const listApps = (database: Database, viewer: Viewer) =>
  database
    .select({
      id: oauthConsent.id,
      name: oauthClient.name,
      scopes: oauthConsent.scopes,
      connected: oauthConsent.updatedAt,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(isOf(viewer))
    .orderBy(desc(oauthConsent.updatedAt))
    .all()
    .map(({ id, name, scopes, connected }) => ({
      id,
      name: getName(name),
      canChange: scopes.includes(WRITE),
      connected: connected.getTime(),
    }));

/**
 * An app keeps its access token until the token ends, and nobody can take it back. So the token names the connection it
 * was for, and opens nothing when the person ends that one, also when they connect the app again.
 */
export const CONNECTION_CLAIM = "quilm_connection";

/** The person that an app works for, as long as they keep it connected and nobody blocks them. */
export const findConnection = (database: Database, clientId: string, userId: string) => {
  const found = database
    .select({
      id: oauthConsent.id,
      app: oauthClient.name,
      scopes: oauthConsent.scopes,
      person: user.name,
      email: user.email,
      role: user.role,
      isBlocked: user.banned,
      ssoOrganizationId: oauthConsent.ssoOrganizationId,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, userId)))
    .get();

  if (!found || found.isBlocked) return null;

  const { id, app, scopes, person, email, role, ssoOrganizationId } = found;
  const isAdmin = role === "admin" && ssoOrganizationId === null;

  return { id, user: { id: userId, isAdmin, ssoOrganizationId }, person, email, app: getName(app), scopes };
};

const TOKENS = [oauthAccessToken, oauthRefreshToken] as const;

/** Another client or provider can give the same name to another person. */
export const endLinks = (database: Database, organizationId: string) =>
  database.delete(ssoLink).where(eq(ssoLink.organizationId, organizationId));

/** Ends all that people opened through the provider of an organization. Their accounts stay connected. */
export const endSso = (database: Database, organizationId: string, actingSessionId?: string) => [
  // An app renews its access with its tokens alone, so they would come back with the next consent.
  ...TOKENS.map((table) =>
    database.delete(table).where(
      exists(
        database
          .select({ id: oauthConsent.id })
          .from(oauthConsent)
          .where(
            and(
              eq(oauthConsent.ssoOrganizationId, organizationId),
              eq(oauthConsent.clientId, table.clientId),
              eq(oauthConsent.userId, table.userId),
            ),
          ),
      ),
    ),
  ),
  database.delete(oauthConsent).where(eq(oauthConsent.ssoOrganizationId, organizationId)),
  database
    .delete(session)
    .where(
      and(
        eq(session.ssoOrganizationId, organizationId),
        actingSessionId === undefined ? undefined : ne(session.id, actingSessionId),
      ),
    ),
];

/** Finds the connection when the app opens now what it opens after the next decision. */
export const selectSameReach = (database: Database, clientId: string, { id, ssoOrganizationId }: Viewer) =>
  database
    .select({ id: oauthConsent.id, scopes: oauthConsent.scopes })
    .from(oauthConsent)
    .where(
      and(
        eq(oauthConsent.clientId, clientId),
        eq(oauthConsent.userId, id),
        ssoOrganizationId === null
          ? isNull(oauthConsent.ssoOrganizationId)
          : eq(oauthConsent.ssoOrganizationId, ssoOrganizationId),
      ),
    );

type Consent = { readonly scopes: readonly string[] };

/** An old token would otherwise get the right to change back, after the person took it away and gave it again. */
export const hasSameRights = (before: Consent | null | undefined, after: Consent | null) =>
  before != null && before.scopes.includes(WRITE) === after?.scopes.includes(WRITE);

type Decision = {
  /** The session of the decision, which can already have a code for it. */
  readonly sessionId?: string;
  /** The codes from before the decision, also of this session. */
  readonly olderCodes?: readonly string[];
  /** Whether the app opened the same before the decision. */
  readonly isSameReach?: boolean;
};

const isCode = (userId: string, clientId?: string) =>
  and(
    like(verification.value, '{"type":"authorization_code"%'),
    like(verification.value, `%"userId":${JSON.stringify(userId)}%`),
    clientId === undefined ? undefined : like(verification.value, `%"client_id":${JSON.stringify(clientId)}%`),
  );

export const listCodes = async (database: Database, userId: string, clientId: string) => {
  const codes = await database.select({ id: verification.id }).from(verification).where(isCode(userId, clientId));

  return codes.map(({ id }) => id);
};

/** Ends what an app can still trade for access. The session of a decision can already have a code for it. */
const endCodes = (
  database: Pick<Database, "delete">,
  userId: string,
  clientId?: string,
  { sessionId, olderCodes = [] }: Pick<Decision, "sessionId" | "olderCodes"> = {},
) => [
  database
    .delete(verification)
    .where(
      and(
        isCode(userId, clientId),
        sessionId === undefined
          ? undefined
          : or(
              notLike(verification.value, `%"sessionId":${JSON.stringify(sessionId)}%`),
              inArray(verification.id, olderCodes),
            ),
      ),
    ),
  database
    .delete(deviceCode)
    .where(
      and(
        eq(deviceCode.userId, userId),
        eq(deviceCode.status, "approved"),
        clientId === undefined ? undefined : eq(deviceCode.oauthClientId, clientId),
      ),
    ),
];

/**
 * An app keeps its access when the person connects it again, but not with other rights or other organizations. So
 * these run together with the statement that writes down the decision, and before it.
 */
export const endOtherAccess = (
  database: Database,
  clientId: string,
  viewer: Viewer,
  { isSameReach = true, ...decision }: Decision = {},
) => [
  // A code from before would give what the person decides now.
  ...endCodes(database, viewer.id, clientId, decision),
  ...TOKENS.map((table) =>
    database
      .delete(table)
      .where(
        and(
          eq(table.clientId, clientId),
          eq(table.userId, viewer.id),
          isSameReach ? notExists(selectSameReach(database, clientId, viewer)) : undefined,
        ),
      ),
  ),
];

/**
 * With another reach it is another connection, so the access tokens from before open nothing. The same person can decide
 * in another tab since `isSameReach` was read, so the row itself has a say too.
 */
export const setConsentOrganization = (
  database: Database,
  clientId: string,
  { id, ssoOrganizationId }: Viewer,
  isSameReach: boolean,
) => {
  const reach = oauthConsent.ssoOrganizationId;
  const isOther = ssoOrganizationId === null ? isNotNull(reach) : or(isNull(reach), ne(reach, ssoOrganizationId));

  return database
    .update(oauthConsent)
    .set({ ssoOrganizationId, id: crypto.randomUUID() })
    .where(and(eq(oauthConsent.clientId, clientId), eq(oauthConsent.userId, id), isSameReach ? isOther : undefined));
};

const disconnect = (database: Database, userId: string, clientId?: string) =>
  database.transaction((transaction) => {
    for (const table of [...TOKENS, oauthConsent]) {
      transaction
        .delete(table)
        .where(and(eq(table.userId, userId), clientId === undefined ? undefined : eq(table.clientId, clientId)))
        .run();
    }
    // A code from before would work again with the next consent.
    for (const statement of endCodes(transaction, userId, clientId)) statement.run();
  });

/** Someone who knew the old password can have connected an app. */
export const disconnectApps = (database: Database, userId: string) => disconnect(database, userId);

export const disconnectApp = (database: Database, viewer: Viewer, id: string, actor: Actor) => {
  const { id: userId } = viewer;
  const found = database
    .select({ clientId: oauthConsent.clientId, name: oauthClient.name })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .where(and(eq(oauthConsent.id, id), isOf(viewer)))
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
