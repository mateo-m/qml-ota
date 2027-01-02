import type { GenericEndpointContext } from "@better-auth/core";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth/types";
import { and, eq, exists, inArray, isNotNull, ne, notExists } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { NAME } from "../shared/limits.ts";
import { type Database, runTogether } from "./database.ts";
import { isOpen } from "./invitations.ts";
import { type Actor, logAccount, logOrganization } from "./log.ts";
import { type Attempt, createAttempt, createSignInAddress, discover, ProviderRefusal, readPerson } from "./oidc.ts";
import { isOnlyIn } from "./organizations.ts";
import type { Outside } from "./outside.ts";
import { endRemoval, selectRemoval } from "./removals.ts";
import { account, invitation, member, organization, passkey, session, sso, ssoLink, user } from "./schema.ts";
import { getCallback, readDomain, SSO_PURPOSE } from "./sso.ts";
import type { Vault } from "./vault.ts";
import { readVisitor } from "./visitor.ts";

// The SSO plugin of Better Auth keeps the client secret as plain text, links accounts by their email address, and asks
// addresses that an owner chose without a limit for their answer. So this is an own, small one.

const COOKIE_SECONDS = 10 * 60;

/** The cookie that the two-step sign-in of Better Auth looks for after the first step. */
const SECOND_STEP_COOKIE = "two_factor";

/** What the page tells the person after the way back from the provider. */
export type SsoAnswer =
  "done" | "code" | "confirm" | "refused" | "setup" | "expired" | "email" | "removed" | "blocked" | "failed";

type Options = {
  readonly database: Database;
  readonly vault: Vault;
  readonly outside: Outside;
  readonly url: string;
};

/** Ties the way back to the browser that started, and to the settings at that time. */
type Started = Attempt & {
  readonly organizationId: string;
  readonly slug: string;
  readonly version: string;
  /** A member who was signed in already. Their address at the provider can be another one. */
  readonly userId?: string;
};

/** Who the provider says that it is. */
type Arrival = { readonly subject: string; readonly email: string };

/** A person at the provider who already has an account here. */
type Waiting = Arrival & {
  readonly organizationId: string;
  readonly version: string;
  readonly userId: string;
};

const COOKIES = { started: "quilm_sso", waiting: "quilm_sso_link" } as const;

type Cookies = { started: Started; waiting: Waiting };

const createTooLate = () => new APIError("GONE", { message: "This took too long. Start the single sign-on again." });

const readName = (name: string | null, email: string) =>
  (name?.trim().replaceAll(/\s+/g, " ") || email.split("@")[0] || email).slice(0, NAME.maxLength);

const getEmailDomain = (email: string) => {
  const [name, domain = "", ...others] = email.split("@");

  return name && others.length === 0 ? readDomain(domain) : null;
};

/** The way in through the identity provider of an organization. */
export const createSsoSignIn = ({ database, vault, outside, url }: Options) => {
  // The browser takes a cookie with this prefix only from this server, not from another one on the same domain.
  const prefix = url.startsWith("https:") ? ("host" as const) : undefined;

  const setCookie = (ctx: GenericEndpointContext, kind: keyof Cookies, value: string, maxAge: number) =>
    ctx.setCookie(COOKIES[kind], value, {
      ...(prefix && { prefix }),
      secure: prefix !== undefined,
      httpOnly: true,
      // The provider sends the person back from another site.
      sameSite: "lax",
      path: "/",
      maxAge,
    });

  const keep = async <Kind extends keyof Cookies>(ctx: GenericEndpointContext, kind: Kind, value: Cookies[Kind]) => {
    const text = JSON.stringify({ ...value, until: Date.now() + COOKIE_SECONDS * 1000 });

    setCookie(ctx, kind, await vault.encrypt(`sso ${kind}`, text), COOKIE_SECONDS);
  };

  const forget = (ctx: GenericEndpointContext, kind: keyof Cookies) => setCookie(ctx, kind, "", 0);

  const readCookie = async <Kind extends keyof Cookies>(
    ctx: GenericEndpointContext,
    kind: Kind,
  ): Promise<Cookies[Kind] | null> => {
    const text = ctx.getCookie(COOKIES[kind], prefix);

    if (!text) return null;
    try {
      const value = JSON.parse(await vault.decrypt(`sso ${kind}`, text)) as Cookies[Kind] & { until: number };

      return value.until > Date.now() ? value : null;
    } catch {
      return null;
    }
  };

  const isCurrent = (organizationId: string, version: string) =>
    and(eq(sso.organizationId, organizationId), eq(sso.version, version), isNotNull(sso.provedDomain));

  /** The settings, as long as the domain is proved and nobody changed the provider since. */
  const findSettings = async (organizationId: string, version: string) => {
    const [found] = await database
      .select()
      .from(sso)
      .innerJoin(organization, eq(organization.id, sso.organizationId))
      .where(isCurrent(organizationId, version));

    return found && { ...found.sso, slug: found.organization.slug, name: found.organization.name };
  };

  /**
   * Takes a new session back when the provider changed before the session was there. A later change ends it by itself.
   * Answers whether the session stays.
   */
  const keepSession = async (id: string, organizationId: string, version: string) => {
    const current = database.select({ id: sso.organizationId }).from(sso).where(isCurrent(organizationId, version));
    const ended = await database
      .delete(session)
      .where(and(eq(session.id, id), notExists(current)))
      .returning({ id: session.id });

    return ended.length === 0;
  };

  type Settings = NonNullable<Awaited<ReturnType<typeof findSettings>>>;

  const findUser = async (id: string) => {
    const [found] = await database.select().from(user).where(eq(user.id, id));

    return found;
  };

  const readRole = async (organizationId: string, userId: string) => {
    const [found] = await database
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));

    return found?.role;
  };

  const isInvited = (organizationId: string, emails: readonly string[]) =>
    and(eq(invitation.organizationId, organizationId), inArray(invitation.email, emails), isOpen());

  const selectInvited = (organizationId: string, emails: readonly string[], role?: string) =>
    database
      .select({ role: invitation.role, email: invitation.email })
      .from(invitation)
      .where(and(isInvited(organizationId, emails), role === undefined ? undefined : eq(invitation.role, role)));

  /** Whether an admin removed the person, and nobody invited them since. */
  const isRemoved = async (
    organizationId: string,
    known: { readonly id: string; readonly email: string } | undefined,
    { subject, email }: Arrival,
  ) => {
    if (known && (await readRole(organizationId, known.id)) !== undefined) return false;

    const emails = [email, known?.email ?? email];

    return (
      (await selectRemoval(database, organizationId, { emails, subject })).length > 0 &&
      (await selectInvited(organizationId, emails)).length === 0
    );
  };

  /** Nobody else may use this account, as they could before the provider changed. */
  const canLinkAgain = async ({ id, role }: typeof user.$inferSelect, { organizationId }: Settings) => {
    const has = (table: typeof passkey | typeof ssoLink, isOf = eq(table.userId, id)) =>
      exists(database.select({ id: table.userId }).from(table).where(isOf));
    const ways = await Promise.all(
      [
        has(passkey),
        has(ssoLink),
        exists(
          database
            .select({ id: account.id })
            .from(account)
            .where(and(eq(account.userId, id), isNotNull(account.password))),
        ),
      ].map((way) =>
        database
          .select({ id: user.id })
          .from(user)
          .where(and(eq(user.id, id), way)),
      ),
    );

    return (
      role !== "admin" &&
      ways.every((found) => found.length === 0) &&
      (await readRole(organizationId, id)) !== undefined &&
      isOnlyIn(database, id, organizationId)
    );
  };

  type LinkOptions = {
    /** What has to happen at the same moment, before the rest. */
    readonly first?: readonly { readonly run: () => unknown }[];
    /** Someone else with the same address can come back from the provider at the same moment. */
    readonly isOnlyLink?: boolean;
  };

  /**
   * Connects the person at the provider with the account, and lets it join. Answers whether it did, because the
   * settings can change while the provider is asked, and someone else can connect that person.
   */
  const link = async (
    settings: Settings,
    arrival: Arrival,
    person: { readonly id: string; readonly email: string },
    actor: Actor,
    { first = [], isOnlyLink = false }: LinkOptions = {},
  ): Promise<boolean> => {
    const { organizationId, version } = settings;
    const { subject, email } = arrival;
    const { id: userId } = person;
    const emails = [email, person.email];
    const isMember = (await readRole(organizationId, userId)) !== undefined;
    const membership = database
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
    const removal = selectRemoval(database, organizationId, { emails, subject });
    const invitations = await selectInvited(organizationId, emails);
    const invited = invitations[0]?.role ?? null;
    const role = invited ?? settings.role;

    const isOfOther = database
      .select({ id: ssoLink.userId })
      .from(ssoLink)
      .where(and(eq(ssoLink.organizationId, organizationId), eq(ssoLink.subject, subject), ne(ssoLink.userId, userId)));

    const anyLink = database.select({ id: ssoLink.userId }).from(ssoLink).where(eq(ssoLink.userId, userId));

    const isLinked = await runTogether(
      database,
      [
        ...first,
        database
          .insert(ssoLink)
          .values({ organizationId, subject, userId, email })
          .onConflictDoUpdate({ target: [ssoLink.organizationId, ssoLink.subject], set: { email } }),
        ...(isMember
          ? []
          : [
              database.insert(member).values({ id: crypto.randomUUID(), organizationId, userId, role }),
              endRemoval(database, organizationId, { emails, subject }),
            ]),
        database
          .update(invitation)
          // A second way in would give them a second place.
          .set({ status: isMember ? "canceled" : "accepted" })
          .where(isInvited(organizationId, emails)),
      ],
      database
        .select({ id: sso.organizationId })
        .from(sso)
        .where(
          and(
            isCurrent(organizationId, version),
            isMember
              ? exists(membership)
              : and(
                  notExists(membership),
                  invited === null
                    ? and(eq(sso.role, role), notExists(removal))
                    : exists(selectInvited(organizationId, emails, invited)),
                ),
            notExists(isOfOther),
            isOnlyLink ? notExists(anyLink) : undefined,
          ),
        ),
    );

    if (!isLinked) {
      // They joined in the meantime, with an invitation or in another tab.
      const isMemberNow = !isMember && (await readRole(organizationId, userId)) !== undefined;

      return isMemberNow && link(settings, arrival, person, actor, { first, isOnlyLink });
    }

    for (const { role, email: subject } of isMember ? invitations : []) {
      logOrganization(database, {
        organizationId,
        action: "invitation-canceled",
        subject,
        detail: role,
        ...actor,
      });
    }
    if (!isMember) logOrganization(database, { organizationId, userId, action: "joined", detail: role, ...actor });

    return true;
  };

  /** Asks for the code of the two-step sign-in, as Better Auth does after the password. */
  const askForCode = async (ctx: GenericEndpointContext, userId: string, { organizationId, version }: Settings) => {
    const { internalAdapter, createAuthCookie, secret } = ctx.context;
    const identifier = `2fa-${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + COOKIE_SECONDS * 1000);
    const cookie = createAuthCookie(SECOND_STEP_COOKIE, { maxAge: COOKIE_SECONDS });

    for (const [name, value] of [
      [`sso-${identifier}`, JSON.stringify([organizationId, version])],
      [`2fa-attempts-${identifier}`, "0"],
      [identifier, userId],
    ] as const) {
      await internalAdapter.createVerificationValue({ identifier: name, value, expiresAt });
    }
    await ctx.setSignedCookie(cookie.name, identifier, secret, cookie.attributes);
  };

  const signIn = async (ctx: GenericEndpointContext, userId: string, settings: Settings): Promise<SsoAnswer> => {
    const found = await findUser(userId);

    if (!found) return "blocked";
    if (found.twoFactorEnabled) {
      await askForCode(ctx, userId, settings);

      return "code";
    }

    const { organizationId, version } = settings;
    const created = await ctx.context.internalAdapter.createSession(userId, false, {
      ssoOrganizationId: organizationId,
    });

    if (!(await keepSession(created.id, organizationId, version))) return "expired";

    await setSessionCookie(ctx, { session: created, user: found });
    logAccount(database, {
      userId,
      action: "signed-in",
      detail: "sso",
      person: found.name,
      email: found.email,
      ...readVisitor(new Headers(ctx.headers)),
    });

    return "done";
  };

  const finish = async (ctx: GenericEndpointContext, query: URLSearchParams): Promise<SsoAnswer> => {
    const started = await readCookie(ctx, "started");

    if (!started || query.get("state") !== started.state || ctx.params?.slug !== started.slug) return "expired";

    forget(ctx, "started");

    const settings = await findSettings(started.organizationId, started.version);

    if (!settings) return "expired";

    const { organizationId, issuer, version, provedDomain } = settings;
    const code = query.get("code");

    if ((query.get("iss") ?? issuer) !== issuer) return "failed";
    if (query.has("error") || !code) return "refused";

    const provider = await discover(outside, issuer);
    const clientSecret = await vault.decrypt(SSO_PURPOSE, settings.clientSecret);
    const { subject, email, name, isVerified } = await readPerson(
      outside,
      provider,
      { issuer, clientId: settings.clientId, clientSecret },
      started,
      getCallback(ctx.context.baseURL, started.slug),
      code,
    );

    // The provider of an organization has a say only about its own people.
    // Another spelling of the domain would be another account here.
    if (!email || !isVerified || !getEmailDomain(email) || !email.endsWith(`@${provedDomain}`)) return "email";

    const arrival = { subject, email };
    const visitor = readVisitor(new Headers(ctx.headers));
    const [linked] = await database
      .select({ userId: ssoLink.userId })
      .from(ssoLink)
      .where(and(eq(ssoLink.organizationId, organizationId), eq(ssoLink.subject, subject)));
    const [found] = await database
      .select()
      .from(user)
      .where(linked ? eq(user.id, linked.userId) : eq(user.email, email));
    // Otherwise a member whose address has another domain would get a second account here.
    const known = found ?? (started.userId === undefined ? undefined : await findUser(started.userId));

    if (!known && started.userId !== undefined) return "expired";
    if (known?.banned) return "blocked";
    if (await isRemoved(organizationId, known, arrival)) return "removed";
    if (!known) {
      const person = { id: crypto.randomUUID(), name: readName(name, email), email };

      const isLinked = await link(
        settings,
        arrival,
        person,
        { person: person.name, email, ...visitor },
        {
          first: [database.insert(user).values({ ...person, role: "user" })],
        },
      );

      return isLinked ? signIn(ctx, person.id, settings) : "expired";
    }
    if (linked || (found && (await canLinkAgain(known, settings)))) {
      const actor = { person: known.name, email: known.email, ...visitor };
      const isLinked = await link(settings, arrival, known, actor, { isOnlyLink: !linked });

      return isLinked ? signIn(ctx, known.id, settings) : "expired";
    }

    // The account can belong to someone else, or be open in other organizations. So its own person has to agree.
    await keep(ctx, "waiting", { organizationId, version, ...arrival, userId: known.id });

    return "confirm";
  };

  const readWaiting = async (ctx: GenericEndpointContext) => {
    const waiting = await readCookie(ctx, "waiting");
    const settings = waiting && (await findSettings(waiting.organizationId, waiting.version));
    const known = waiting && (await findUser(waiting.userId));

    return settings && known ? { settings, known, arrival: waiting } : null;
  };

  const selectProved = () =>
    database
      .select({ sso, slug: organization.slug })
      .from(sso)
      .innerJoin(organization, eq(organization.id, sso.organizationId))
      .$dynamic();

  const findByDomain = async (domain: string) => {
    const [found] = await selectProved().where(eq(sso.provedDomain, domain));

    return found;
  };

  /** Someone outside an organization does not learn that it exists. */
  const findOwn = async (userId: string, slug: string, ssoOrganizationId: string | null = null) => {
    const [found] = await selectProved()
      .innerJoin(member, and(eq(member.organizationId, sso.organizationId), eq(member.userId, userId)))
      .where(
        and(
          eq(organization.slug, slug),
          isNotNull(sso.provedDomain),
          ssoOrganizationId === null ? undefined : eq(organization.id, ssoOrganizationId),
        ),
      );

    return found;
  };

  /** The organization and the version of its settings, when a code is the second step of this way in. */
  const findFirstStep = async (ctx: GenericEndpointContext | null) => {
    if (!ctx?.path.startsWith("/two-factor/verify-")) return null;

    const { name } = ctx.context.createAuthCookie(SECOND_STEP_COOKIE);
    const identifier = await ctx.getSignedCookie(name, ctx.context.secret);
    const first = await ctx.context.internalAdapter.findVerificationValue(`sso-${identifier}`);

    return first && (JSON.parse(first.value) as [string, string]);
  };

  return {
    id: "quilm-sso",
    schema: {
      session: { fields: { ssoOrganizationId: { type: "string", required: false, input: false } } },
    },
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            create: {
              before: async (created, ctx) => {
                const first = await findFirstStep(ctx);

                if (!first) return;
                if (!(await findSettings(...first))) {
                  throw new APIError("UNAUTHORIZED", { message: "This took too long. Go back and sign in again." });
                }

                return { data: { ...created, ssoOrganizationId: first[0] } };
              },
              after: async ({ id }, ctx) => {
                const first = await findFirstStep(ctx);

                if (first) await keepSession(id, ...first);
              },
            },
          },
        },
      },
    }),
    hooks: {
      after: [
        {
          // The next code turns on the two-step sign-in, so it is no longer the one that the provider led to.
          matcher: ({ path }) => path === "/two-factor/enable",
          handler: createAuthMiddleware(async (ctx) => {
            const { name, attributes } = ctx.context.createAuthCookie(SECOND_STEP_COOKIE);

            ctx.setCookie(name, "", { ...attributes, maxAge: 0 });
          }),
        },
      ],
    },
    endpoints: {
      startSso: createAuthEndpoint("/sso/start", { method: "POST" }, async (ctx) => {
        const { email, organization: wanted } = (ctx.body ?? {}) as {
          readonly email?: unknown;
          /** A member can name their organization, because their address here can have another domain. */
          readonly organization?: unknown;
        };
        const opened = typeof wanted === "string" ? await getSessionFromCtx(ctx) : null;
        const current = opened?.user;
        const scope = opened?.session as Partial<typeof session.$inferSelect> | undefined;
        const address = current?.email ?? (typeof email === "string" ? email : "");
        const domain = getEmailDomain(address);
        const found = current
          ? await findOwn(current.id, String(wanted), scope?.ssoOrganizationId)
          : domain && (await findByDomain(domain));

        if (!found) {
          throw new APIError("NOT_FOUND", {
            message: "No organization uses single sign-on for this email address. Sign in another way.",
          });
        }

        const { organizationId, version, issuer, clientId, provedDomain } = found.sso;
        const { slug } = found;
        const attempt = createAttempt();

        try {
          const url = await createSignInAddress(
            await discover(outside, issuer),
            clientId,
            attempt,
            getCallback(ctx.context.baseURL, slug),
            domain === provedDomain ? address : null,
          );

          await keep(ctx, "started", {
            ...attempt,
            organizationId,
            slug,
            version,
            ...(current && { userId: current.id }),
          });

          return ctx.json({ url, organization: slug });
        } catch (error) {
          console.error(error instanceof Problem ? error.message : error);

          throw new APIError("BAD_GATEWAY", {
            message: "The sign-in page of your organization does not answer. Try again later.",
          });
        }
      }),

      finishSso: createAuthEndpoint("/sso/callback/:slug", { method: "GET" }, async (ctx) => {
        const { searchParams } = new URL(ctx.request?.url ?? url);
        const answer = await finish(ctx, searchParams).catch((error: unknown): SsoAnswer => {
          console.error(error instanceof Error ? error.message : error);

          return error instanceof ProviderRefusal ? "setup" : "failed";
        });

        throw ctx.redirect(`${url}/?sso=${answer}`);
      }),

      /** What waits for the word of the person, for the page that asks them. */
      readSsoLink: createAuthEndpoint("/sso/link", { method: "GET" }, async (ctx) => {
        const waiting = await readWaiting(ctx);

        return ctx.json(waiting && { organization: waiting.settings.name, email: waiting.known.email });
      }),

      confirmSsoLink: createAuthEndpoint("/sso/link", { method: "POST" }, async (ctx) => {
        const waiting = await readWaiting(ctx);
        const current = await getSessionFromCtx(ctx);

        if (!waiting) throw createTooLate();
        if (!current) throw new APIError("UNAUTHORIZED", { message: "Sign in again." });

        const { settings, known, arrival } = waiting;
        const { ssoOrganizationId, impersonatedBy } = current.session as Partial<typeof session.$inferSelect>;
        const { organizationId, isRequired } = settings;

        if (current.user.id !== known.id || ssoOrganizationId || impersonatedBy) {
          throw new APIError("FORBIDDEN", {
            message: `Sign in as ${known.email} the way you did before, and then connect the account.`,
          });
        }

        const actor = { person: known.name, email: known.email, ...readVisitor(new Headers(ctx.headers)) };
        // The organization is open for these two anyway, and the session keeps their other rights.
        const isExempt = known.role === "admin" || (await readRole(organizationId, known.id)) === "owner";
        const isLinked = await link(
          settings,
          arrival,
          known,
          actor,
          // They showed both, so the organization opens without another way through the provider.
          isRequired && !isExempt
            ? {
                first: [
                  database
                    .update(session)
                    .set({ ssoOrganizationId: organizationId })
                    .where(eq(session.id, current.session.id)),
                ],
              }
            : {},
        );

        if (!isLinked) throw createTooLate();

        logOrganization(database, { organizationId, userId: known.id, action: "sso-linked", ...actor });
        forget(ctx, "waiting");

        return ctx.json({ slug: settings.slug });
      }),

      cancelSsoLink: createAuthEndpoint("/sso/cancel", { method: "POST" }, async (ctx) => {
        forget(ctx, "waiting");

        return ctx.json(null);
      }),
    },
  } satisfies BetterAuthPlugin;
};
