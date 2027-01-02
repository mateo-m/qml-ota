import type { GenericEndpointContext } from "@better-auth/core";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth/types";
import { and, eq, exists, isNotNull } from "drizzle-orm";

import { Problem } from "../../src/problem.js";
import { NAME } from "../shared/limits.ts";
import { type Database, runTogether } from "./database.ts";
import { isOpen } from "./invitations.ts";
import { type Actor, logAccount, logOrganization } from "./log.ts";
import { type Attempt, createAttempt, createSignInAddress, discover, ProviderRefusal, readPerson } from "./oidc.ts";
import { isOnlyIn } from "./organizations.ts";
import type { Outside } from "./outside.ts";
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
export type SsoAnswer = "done" | "code" | "confirm" | "refused" | "setup" | "expired" | "email" | "blocked" | "failed";

type Options = {
  readonly database: Database;
  readonly vault: Vault;
  readonly outside: Outside;
  readonly url: string;
};

/** Ties the way back to the browser that started, and to the settings at that time. */
type Started = Attempt & { readonly organizationId: string; readonly slug: string; readonly version: string };

/** A person at the provider whose email address already has an account here. */
type Waiting = {
  readonly organizationId: string;
  readonly version: string;
  readonly subject: string;
  readonly userId: string;
};

const COOKIES = { started: "quilm_sso", waiting: "quilm_sso_link" } as const;

type Cookies = { started: Started; waiting: Waiting };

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

  /** The settings, as long as the domain is proved and nobody changed the provider since. */
  const findSettings = async (organizationId: string, version: string) => {
    const [found] = await database
      .select()
      .from(sso)
      .innerJoin(organization, eq(organization.id, sso.organizationId))
      .where(and(eq(sso.organizationId, organizationId), eq(sso.version, version), isNotNull(sso.provedDomain)));

    return found && { ...found.sso, slug: found.organization.slug, name: found.organization.name };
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

  /** Connects the person at the provider with the account, and lets it join. */
  const link = async (
    { organizationId, role }: Settings,
    subject: string,
    { id: userId, email }: { readonly id: string; readonly email: string },
    actor: Actor,
    first: readonly { readonly run: () => unknown }[] = [],
  ) => {
    const isMember = (await readRole(organizationId, userId)) !== undefined;
    const invited = and(eq(invitation.organizationId, organizationId), eq(invitation.email, email), isOpen());
    // They are in now, and a second way in would give them a second place.
    const invitations = await database.select({ role: invitation.role }).from(invitation).where(invited);

    await runTogether(database, [
      ...first,
      database.insert(ssoLink).values({ organizationId, subject, userId }).onConflictDoNothing(),
      ...(isMember
        ? []
        : [
            // Two tabs that come back at the same moment get the same id, so only one of them adds the person.
            database
              .insert(member)
              .values({ id: `${organizationId}.${userId}`, organizationId, userId, role })
              .onConflictDoNothing(),
          ]),
      database.update(invitation).set({ status: "canceled" }).where(invited),
    ]);
    for (const { role } of invitations) {
      logOrganization(database, {
        organizationId,
        action: "invitation-canceled",
        subject: email,
        detail: role,
        ...actor,
      });
    }
    if (!isMember) logOrganization(database, { organizationId, userId, action: "joined", detail: role, ...actor });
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

    const { organizationId } = settings;
    const created = await ctx.context.internalAdapter.createSession(userId, false, {
      ssoOrganizationId: organizationId,
    });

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

    const { organizationId, issuer, version, domain } = settings;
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
    if (!email || !isVerified || getEmailDomain(email) !== domain) return "email";

    const visitor = readVisitor(new Headers(ctx.headers));
    const [linked] = await database
      .select({ userId: ssoLink.userId })
      .from(ssoLink)
      .where(and(eq(ssoLink.organizationId, organizationId), eq(ssoLink.subject, subject)));
    const [known] = await database
      .select()
      .from(user)
      .where(linked ? eq(user.id, linked.userId) : eq(user.email, email));

    if (known?.banned) return "blocked";
    if (!known) {
      const person = { id: crypto.randomUUID(), name: readName(name, email), email };

      await link(settings, subject, person, { person: person.name, email, ...visitor }, [
        database.insert(user).values({ ...person, role: "user" }),
      ]);

      return signIn(ctx, person.id, settings);
    }
    if (linked || (await canLinkAgain(known, settings))) {
      await link(settings, subject, known, { person: known.name, email: known.email, ...visitor });

      return signIn(ctx, known.id, settings);
    }

    // The account can belong to someone else, or be open in other organizations. So its own person has to agree.
    await keep(ctx, "waiting", { organizationId, version, subject, userId: known.id });

    return "confirm";
  };

  const readWaiting = async (ctx: GenericEndpointContext) => {
    const waiting = await readCookie(ctx, "waiting");
    const settings = waiting && (await findSettings(waiting.organizationId, waiting.version));
    const known = waiting && (await findUser(waiting.userId));

    return settings && known ? { settings, known, subject: waiting.subject } : null;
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
                if (!ctx?.path.startsWith("/two-factor/verify-")) return;

                const { name } = ctx.context.createAuthCookie(SECOND_STEP_COOKIE);
                const identifier = await ctx.getSignedCookie(name, ctx.context.secret);
                const first = await ctx.context.internalAdapter.findVerificationValue(`sso-${identifier}`);

                if (!first) return;

                const [organizationId, version] = JSON.parse(first.value) as [string, string];

                if (!(await findSettings(organizationId, version))) {
                  throw new APIError("UNAUTHORIZED", { message: "This took too long. Go back and sign in again." });
                }

                return { data: { ...created, ssoOrganizationId: organizationId } };
              },
            },
          },
        },
      },
    }),
    endpoints: {
      startSso: createAuthEndpoint("/sso/start", { method: "POST" }, async (ctx) => {
        const { email } = (ctx.body ?? {}) as { readonly email?: unknown };
        const domain = typeof email === "string" ? getEmailDomain(email) : null;
        const [found] = domain
          ? await database
              .select({ sso, slug: organization.slug })
              .from(sso)
              .innerJoin(organization, eq(organization.id, sso.organizationId))
              .where(eq(sso.provedDomain, domain))
          : [];

        if (!found) {
          throw new APIError("NOT_FOUND", {
            message: "No organization uses single sign-on for this email address. Sign in another way.",
          });
        }

        const { organizationId, version, issuer, clientId } = found.sso;
        const { slug } = found;
        const attempt = createAttempt();

        try {
          const address = await createSignInAddress(
            await discover(outside, issuer),
            clientId,
            attempt,
            getCallback(ctx.context.baseURL, slug),
            String(email),
          );

          await keep(ctx, "started", { ...attempt, organizationId, slug, version });

          return ctx.json({ url: address });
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

        if (!waiting) throw new APIError("GONE", { message: "This took too long. Start the single sign-on again." });
        if (!current) throw new APIError("UNAUTHORIZED", { message: "Sign in again." });

        const { settings, known, subject } = waiting;
        const { ssoOrganizationId } = current.session as Partial<typeof session.$inferSelect>;
        const { organizationId, isRequired } = settings;

        if (current.user.id !== known.id || ssoOrganizationId) {
          throw new APIError("FORBIDDEN", {
            message: `Sign in as ${known.email} the way you did before, and then connect the account.`,
          });
        }

        const actor = { person: known.name, email: known.email, ...readVisitor(new Headers(ctx.headers)) };

        await link(settings, subject, known, actor);
        logOrganization(database, { organizationId, userId: known.id, action: "sso-linked", ...actor });
        // They showed both, so the organization opens without another way through the provider.
        if (isRequired && (await readRole(organizationId, known.id)) !== "owner") {
          await database
            .update(session)
            .set({ ssoOrganizationId: organizationId })
            .where(eq(session.id, current.session.id));
        }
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
