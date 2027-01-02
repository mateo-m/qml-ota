import { and, eq, exists, isNotNull, ne, notExists, type SQL } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { BUILT_IN } from "../shared/permissions.ts";
import { TOKENS } from "./apps.ts";
import { type Database, runTogether } from "./database.ts";
import { logOrganization } from "./log.ts";
import { discover } from "./oidc.ts";
import { hasPeople } from "./organizations.ts";
import type { Outside } from "./outside.ts";
import { checkGiven, type Viewer as Member } from "./roles.ts";
import { oauthConsent, organization, organizationRole, session, sso, ssoLink } from "./schema.ts";
import type { Vault } from "./vault.ts";

export const SSO_PURPOSE = "client secret";

type Viewer = Member & { readonly sessionId: string };

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export type SsoValues = {
  readonly issuer: string;
  readonly clientId: string;
  /** Left out to keep the one from before. */
  readonly clientSecret?: string;
  readonly domain: string;
  readonly role: string;
};

type Options = {
  readonly database: Database;
  readonly vault: Vault;
  readonly outside: Outside;
  /** The address of Better Auth on this server. */
  readonly authUrl: string;
};

/** Each organization has its own, so a provider cannot pass its answer off as the one of another organization. */
export const getCallback = (authUrl: string, slug: string) => `${authUrl}/sso/callback/${encodeURIComponent(slug)}`;

const createRandom = () => Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString("hex");

const getRecord = ({ domain, proof }: Pick<typeof sso.$inferSelect, "domain" | "proof">) => ({
  name: `_quilm.${domain}`,
  value: `quilm-verification=${proof}`,
});

/** The domain as the DNS writes it, or `null` for anything else. */
export const readDomain = (text: string) => {
  const domain = URL.parse(`https://${text}`)?.hostname ?? "";

  return DOMAIN.test(domain) && !/[/?#:@]/.test(text) ? domain : null;
};

const createConflict = () =>
  new Problem(409, "Someone else changed these settings at the same moment. Check them and try again.");

const checkOwner = ({ role }: Viewer) => {
  if (role.name !== "owner") throw new Problem(403, "Only an owner can do this.");
};

/** The single sign-on settings of an organization. Only its owners get here. */
export const createSso = ({ database, vault, outside, authUrl }: Options) => {
  const find = async (organizationId: string) => {
    const [found] = await database.select().from(sso).where(eq(sso.organizationId, organizationId));

    return found;
  };

  const read = async ({ organizationId }: Viewer) => {
    const found = await find(organizationId);

    if (!found) throw new Problem(404, "This organization has no single sign-on any more.");

    return found;
  };

  /** What the old provider said about people does not count for the next one. */
  const endSignIns = (organizationId: string, actingSessionId?: string) => [
    database.delete(ssoLink).where(eq(ssoLink.organizationId, organizationId)),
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

  return {
    read: async (viewer: Viewer, slug: string) => {
      checkOwner(viewer);

      const found = await find(viewer.organizationId);

      return {
        callback: getCallback(authUrl, slug),
        connection: found
          ? {
              issuer: found.issuer,
              clientId: found.clientId,
              domain: found.domain,
              role: found.role,
              isProved: found.provedDomain !== null,
              isRequired: found.isRequired,
              record: getRecord(found),
            }
          : null,
      };
    },

    save: async (viewer: Viewer, values: SsoValues) => {
      checkOwner(viewer);

      const { organizationId, actor, sessionId } = viewer;
      const before = await find(organizationId);
      const issuer = values.issuer.trim();
      const clientId = values.clientId.trim();
      const domain = readDomain(values.domain.trim().replace(/^@/, ""));
      const { role, clientSecret } = values;
      const isSameClient = before?.issuer === issuer && before.clientId === clientId;
      const isSameDomain = before?.domain === domain;

      if (!domain) throw new Problem(422, "Enter the part of the email addresses after the @.");
      if (role === "owner") throw new Problem(422, "Nobody becomes an owner this way. Choose another role.");
      checkGiven(database, viewer, role);
      if (!hasPeople(database, organizationId)) {
        throw new Problem(409, "Nobody is in this organization yet. Invite its owner first.");
      }
      // A new provider would otherwise get the secret that belongs to the old one.
      if (clientSecret === undefined && !isSameClient) throw new Problem(422, "Enter the client secret.");

      await discover(outside, issuer);

      const kept = {
        issuer,
        clientId,
        domain,
        role,
        ...(clientSecret !== undefined && { clientSecret: await vault.encrypt(SSO_PURPOSE, clientSecret) }),
        ...(!(isSameClient && isSameDomain) && { version: crypto.randomUUID() }),
        ...(!isSameDomain && { proof: createRandom(), provedDomain: null, isRequired: false }),
      };

      const mine = database
        .select({ id: sso.organizationId })
        .from(sso)
        .where(
          and(
            eq(sso.organizationId, organizationId),
            before && eq(sso.version, before.version),
            before && eq(sso.clientSecret, before.clientSecret),
            before && eq(sso.isRequired, before.isRequired),
            before && eq(sso.role, before.role),
          ),
        );
      const given = database
        .select({ id: organizationRole.id })
        .from(organizationRole)
        .where(and(eq(organizationRole.organizationId, organizationId), eq(organizationRole.role, role)));
      const isSaved = await runTogether(
        database,
        [
          before
            ? database.update(sso).set(kept).where(eq(sso.organizationId, organizationId))
            : database.insert(sso).values({ organizationId, clientSecret: "", proof: "", version: "", ...kept }),
          ...(isSameClient && isSameDomain ? [] : endSignIns(organizationId, sessionId)),
        ],
        database
          .select({ id: organization.id })
          .from(organization)
          .where(
            and(
              eq(organization.id, organizationId),
              before ? exists(mine) : notExists(mine),
              BUILT_IN.some(({ name }) => name === role) ? undefined : exists(given),
            ),
          ),
      );

      if (!isSaved) throw createConflict();

      logOrganization(database, {
        organizationId,
        action: before ? "sso-changed" : "sso-added",
        subject: new URL(issuer).host,
        ...actor,
      });
      if (before?.isRequired && !isSameDomain) {
        logOrganization(database, { organizationId, action: "sso-optional", ...actor });
      }
    },

    /** Anyone could otherwise name the domain of another company, and let its people in as they like. */
    prove: async (viewer: Viewer) => {
      checkOwner(viewer);

      const { organizationId, actor } = viewer;
      const found = await read(viewer);
      const { domain } = found;
      const { name, value } = getRecord(found);

      if (found.provedDomain !== null) return;

      // The holder comes first, so one that verifies the domain during the look at the DNS does not lose it.
      const [other] = await database.select().from(sso).where(eq(sso.provedDomain, domain));
      const texts = await outside.readTexts(name);

      if (!texts.includes(value)) {
        throw new Problem(422, "The DNS record is not there yet. It can take up to an hour. Then try again.");
      }

      if (other && texts.includes(getRecord(other).value)) {
        throw new Problem(409, `Another organization of this dashboard uses ${domain}.`);
      }

      const isSame = and(eq(sso.organizationId, organizationId), eq(sso.proof, found.proof));
      const selectHolder = (isHolder?: SQL) =>
        database
          .select({ id: sso.organizationId })
          .from(sso)
          .where(and(eq(sso.provedDomain, domain), isHolder));

      const isProved = await runTogether(
        database,
        [
          // The domain has a new owner when only their record is there.
          ...(other
            ? [
                database
                  .update(sso)
                  .set({ provedDomain: null, isRequired: false, proof: createRandom(), version: crypto.randomUUID() })
                  .where(eq(sso.organizationId, other.organizationId)),
                ...endSignIns(other.organizationId),
              ]
            : []),
          database.update(sso).set({ provedDomain: domain }).where(isSame),
        ],
        database
          .select({ id: organization.id })
          .from(organization)
          .where(
            and(
              eq(organization.id, organizationId),
              exists(database.select({ id: sso.organizationId }).from(sso).where(isSame)),
              other
                ? exists(selectHolder(and(eq(sso.organizationId, other.organizationId), eq(sso.proof, other.proof))))
                : notExists(selectHolder()),
            ),
          ),
      );

      if (!isProved) throw createConflict();

      if (other) {
        logOrganization(database, { organizationId: other.organizationId, action: "sso-domain-lost", subject: domain });
      }
      logOrganization(database, { organizationId, action: "sso-domain-proved", subject: domain, ...actor });
    },

    setRequired: async (viewer: Viewer, isRequired: boolean) => {
      checkOwner(viewer);

      const { organizationId, actor } = viewer;
      const found = await read(viewer);

      if (found.isRequired === isRequired) return;

      const changed = await database
        .update(sso)
        .set({ isRequired })
        .where(and(eq(sso.organizationId, organizationId), isRequired ? isNotNull(sso.provedDomain) : undefined))
        .returning({ id: sso.organizationId });

      if (changed.length === 0) throw new Problem(409, "Verify the domain first.");

      logOrganization(database, { organizationId, action: isRequired ? "sso-required" : "sso-optional", ...actor });
    },

    remove: async (viewer: Viewer) => {
      checkOwner(viewer);

      const { organizationId, actor, sessionId } = viewer;
      const { issuer } = await read(viewer);

      await runTogether(database, [
        database.delete(sso).where(eq(sso.organizationId, organizationId)),
        ...endSignIns(organizationId, sessionId),
      ]);
      logOrganization(database, {
        organizationId,
        action: "sso-deleted",
        subject: new URL(issuer).host,
        ...actor,
      });
    },
  };
};

export type Sso = ReturnType<typeof createSso>;
