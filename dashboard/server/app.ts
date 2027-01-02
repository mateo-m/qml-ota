import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { Elysia, NotFound, ParseError, t, ValidationError } from "elysia";

import { AGENT_PATH } from "../../src/access.js";
import { Problem } from "../../src/problem.js";
import { VERSION } from "../../src/publish.js";
import { WEBHOOK_EVENTS } from "../shared/events.ts";
import { ADDRESS_LENGTH, NAME, PASSWORD, ROLE_NAME } from "../shared/limits.ts";
import { ABILITIES, type Ability } from "../shared/permissions.ts";
import { THEMES } from "../shared/themes.ts";
import { listPasskeys } from "./accounts.ts";
import { createAgent } from "./agent.ts";
import { disconnectApp, findApp, listApps, removeUnusedApps } from "./apps.ts";
import {
  APP_AUTH,
  AUTH,
  AUTH_PATH,
  CONNECT_PATH,
  createAuth,
  DISCOVERY_PATHS,
  OWN_AUTH,
  SIGNED_OUT_AUTH,
  SSO_CALLBACK,
} from "./auth.ts";
import { createAuthLog } from "./auth-log.ts";
import type { Channel } from "./channel.ts";
import { answerCode, findCode, removeOldCodes } from "./codes.ts";
import type { Database } from "./database.ts";
import { createJoin } from "./join.ts";
import { type Actor, listAccountLog, listOrganizationLog, listServerLog, logAccount, logOrganization } from "./log.ts";
import { cancelInvitation, changeRole, invite, removeMember } from "./members.ts";
import {
  addOrganizations,
  createOrganization,
  deleteOrganization,
  isOnlyIn,
  listAccess,
  listLocked,
  listOrganizations,
  listPeople,
  type Opened,
  removeUsersWithoutOrganization,
  renameOrganization,
} from "./organizations.ts";
import type { Outside } from "./outside.ts";
import { findPicture, readPicture, removePicture, savePicture } from "./pictures.ts";
import { createRole, deleteRole, updateRole } from "./roles.ts";
import { endOtherSessions, endSession, listSessions } from "./sessions.ts";
import { type Admin, createUsers, findAdmin, hasAdmins, listUsers } from "./users.ts";
import { session } from "./schema.ts";
import { createSso } from "./sso.ts";
import type { Vault } from "./vault.ts";
import { ADDRESS_HEADER, type AddressReader, getAddress, readVisitor } from "./visitor.ts";
import type { Webhooks } from "./webhooks.ts";

/** The largest body of a request that needs no session. */
const PUBLIC_BYTES = 4096;

const SIGNED_OUT = [
  /^GET \/api\/(session|(setup|invitations|apps)\/[^/]+)$/,
  /^POST \/api\/(setup|invitations)\/[^/]+\/account$/,
  SSO_CALLBACK,
];

const name = t.String({ ...NAME, pattern: String.raw`\S` });

const person = { name, password: t.String(PASSWORD) };

const email = t.String({ format: "email" });

const role = t.String(ROLE_NAME);

const roleValues = t.Object({
  name: role,
  abilities: t.Array(t.UnionEnum(ABILITIES), { uniqueItems: true }),
});

const webhookValues = t.Object({
  url: t.String({ maxLength: ADDRESS_LENGTH }),
  events: t.Array(t.UnionEnum(WEBHOOK_EVENTS), { minItems: 1, uniqueItems: true }),
});

const ssoValues = t.Object({
  issuer: t.String({ maxLength: ADDRESS_LENGTH }),
  clientId: t.String({ maxLength: ADDRESS_LENGTH, pattern: String.raw`\S` }),
  clientSecret: t.Optional(t.String({ minLength: 1, maxLength: ADDRESS_LENGTH })),
  domain: t.String({ maxLength: 300 }),
  role,
});

const page = t.Object({ before: t.Optional(t.Integer()) });

const pictureValues = t.Object({ picture: t.File() });

const nameValues = t.Object({ name });

// Torph moves changed text on the page, and it puts its styles in a style element that has this hash.
const TORPH = "'sha256-JWZ2MAe97bR/oaG14gLKgvOCAdgGanRMuY3ScytC/qU='";

const SECURITY_HEADERS = {
  "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self' ${TORPH}; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

type Call = {
  readonly request: Request;
  readonly server: (AddressReader & { readonly timeout: (request: Request, seconds: number) => void }) | null;
};

const setCookies = (cookies: readonly string[]) =>
  new Response(null, { status: 204, headers: cookies.map((cookie): [string, string] => ["set-cookie", cookie]) });

type Options = {
  readonly database: Database;
  readonly url: string;
  readonly secret: string;
  readonly vault: Vault;
  readonly outside: Outside;
  readonly channels: readonly Channel[];
  readonly webhooks: Webhooks;
  /** The folder with the built pages. */
  readonly pages: string;
  /** Whether a proxy at this address says who the visitor is. */
  readonly isProxy: (address: string) => boolean;
};

export const createApp = ({ database, url, secret, vault, outside, channels, webhooks, pages, isProxy }: Options) => {
  addOrganizations(database, [...new Set(channels.map(({ organization }) => organization))]);
  // A server that stops in the middle of a sign-up leaves an account that can do nothing.
  removeUsersWithoutOrganization(database);

  const auth = createAuth({ database, url, secret, vault, outside });
  const sso = createSso({ database, vault, outside, authUrl: `${url}${AUTH_PATH}` });
  const join = createJoin(auth, database);
  const users = createUsers(auth, database, url);
  const handleAuth = createAuthLog(auth, database);

  const readCaller = ({ request, server }: Call) => {
    const headers = new Headers(request.headers);

    headers.set(ADDRESS_HEADER, getAddress(request, server, isProxy));

    return { headers, visitor: readVisitor(headers) };
  };

  const addAddress = (call: Call) => new Request(call.request, { headers: readCaller(call).headers });

  const findUser = async (request: Request) => {
    const found = await auth.api.getSession({ headers: request.headers });

    if (!found) return null;

    const { user } = found;
    const { id, impersonatedBy } = found.session;
    const ssoOrganizationId = found.session.ssoOrganizationId ?? null;
    const impersonator = impersonatedBy ? findAdmin(database, impersonatedBy) : null;

    // The session of the admin ends at once when they are blocked, and this one has to end with it.
    if (impersonatedBy && !impersonator) {
      database.delete(session).where(eq(session.id, id)).run();

      return null;
    }

    return {
      id: user.id,
      sessionId: id,
      name: user.name,
      email: user.email,
      hasTwoSteps: user.twoFactorEnabled === true,
      isAdmin: user.role === "admin" && !impersonator && ssoOrganizationId === null,
      impersonator,
      ssoOrganizationId,
    };
  };

  const readUser = async (request: Request) => {
    const user = await findUser(request);

    if (!user) throw new Problem(401, "Sign in again.");

    return user;
  };

  /** The person who asks, and what the log says about them. */
  const openAccount = async (call: Call) => {
    const user = await readUser(call.request);
    const { headers, visitor } = readCaller(call);
    const { impersonator } = user;
    const actor: Actor = {
      ...(impersonator
        ? { person: impersonator.name, email: impersonator.email, actingAs: user.name }
        : { person: user.name, email: user.email }),
      ...visitor,
    };

    return { user, actor, headers };
  };

  const checkSelf = ({ impersonator }: { readonly impersonator: object | null }) => {
    if (impersonator) {
      throw new Problem(
        403,
        "Only the person themselves can change how they sign in. Go back to your own account first.",
      );
    }
  };

  /** The owners of an organization decide who its identity provider lets in, so this is not enough for the rest. */
  const checkWhole = ({ ssoOrganizationId }: { readonly ssoOrganizationId: string | null }) => {
    if (ssoOrganizationId !== null) {
      throw new Problem(
        403,
        "Single sign-on opens only your organization. Sign in with a password or a passkey to do this.",
      );
    }
  };

  /** Every organization of a person sees their picture. */
  const checkPicture = (user: Opened) => {
    if (user.ssoOrganizationId === null || !isOnlyIn(database, user.id, user.ssoOrganizationId)) checkWhole(user);
  };

  const openServer = async (call: Call): Promise<Admin> => {
    const { user, actor, headers } = await openAccount(call);

    if (!user.isAdmin) throw new Problem(403, "Only a server admin can do this.");

    return { userId: user.id, actor, headers };
  };

  /** The organization, the person who asks, and what they can do in it. */
  const findMembership = (
    { user, actor }: { readonly user: Opened; readonly actor: Actor },
    slug: string | undefined,
    missing: string,
    ability?: Ability,
  ) => {
    const membership = listAccess(database, user).find((membership) => membership.slug === slug);

    if (!membership && listLocked(database, user).some((locked) => locked.slug === slug)) {
      throw new Problem(403, "This organization opens only with single sign-on.");
    }
    if (!membership) throw new Problem(404, missing);
    if (ability && !membership.role.abilities.includes(ability)) {
      throw new Problem(403, "Your role does not allow this. Ask an admin of your organization.");
    }

    return { userId: user.id, actor, organizationId: membership.id, role: membership.role };
  };

  const openOrganization = async (call: Call, slug: string, ability?: Ability) =>
    findMembership(await openAccount(call), slug, "This organization does not exist, or you are not in it.", ability);

  const openSso = async (call: Call, slug: string) => {
    const { sessionId } = await readUser(call.request);

    return { ...(await openOrganization(call, slug)), sessionId };
  };

  const openWebhooks = (call: Call, slug: string) => openOrganization(call, slug, "manage-webhooks");

  const countChannels = (slug: string) => channels.filter(({ organization }) => organization === slug).length;

  const findChannel = (account: Parameters<typeof findMembership>[0], name: string, ability?: Ability) => {
    const missing = "This channel does not exist, or you cannot see it.";
    const channel = channels.find((channel) => channel.name === name);
    const membership = findMembership(account, channel?.organization, missing, ability);

    if (!channel) throw new Problem(404, missing);

    return { channel, ...membership };
  };

  // An answer can wait behind several long changes, and Bun would close the connection in this time.
  const keepOpen = ({ request, server }: Call) => server?.timeout(request, 0);

  const openChannel = async (call: Call, name: string, ability?: Ability) => {
    const opened = findChannel(await openAccount(call), name, ability);

    keepOpen(call);

    return opened;
  };

  const listChannels = (user: Opened) =>
    listAccess(database, user).map((membership) => ({
      ...membership,
      channels: channels
        .filter(({ organization }) => organization === membership.slug)
        .map(({ name, id }) => ({ name, id })),
    }));

  const answerAgent = createAgent({ auth, database, url, listChannels, findChannel });

  const answerApp = (request: Request, headers: Headers) => {
    const address = new URL(request.url);

    // The person always decides on the page of the dashboard, so an app cannot pass it or ask for another one.
    headers.delete("cookie");
    for (const name of ["prompt", "max_age"]) address.searchParams.delete(name);
    if (address.pathname === `${AUTH_PATH}/oauth2/register`) removeUnusedApps(database);
    if (address.pathname === `${AUTH_PATH}/device/code`) removeOldCodes(database);

    return handleAuth(new Request(new Request(address, request), { headers }));
  };

  const answerAuth = async ({ request, server }: Call) => {
    const route = `${request.method} ${new URL(request.url).pathname}`;

    if (!AUTH.has(route) && !SSO_CALLBACK.test(route)) throw new NotFound();
    if (APP_AUTH.has(route)) return answerApp(request, readCaller({ request, server }).headers);

    const user = await findUser(request);

    if (user) checkSelf(user);
    if (user && OWN_AUTH.has(route)) checkWhole(user);

    return handleAuth(addAddress({ request, server }));
  };

  const checkAccess = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const isSmall = Number(request.headers.get("content-length") ?? Number.POSITIVE_INFINITY) <= PUBLIC_BYTES;
    const isRead = request.method === "GET" || request.method === "HEAD";
    const route = `${request.method} ${pathname}`;
    const isApp = APP_AUTH.has(route);
    const isPublic =
      !pathname.startsWith("/api/") ||
      isApp ||
      SIGNED_OUT_AUTH.has(route) ||
      SIGNED_OUT.some((known) => known.test(route));

    // The cookie alone does not prove which page sent a change. An app sends no cookie.
    if (!isRead && !isApp && pathname.startsWith("/api/") && request.headers.get("origin") !== url) {
      throw new Problem(
        403,
        `Open the dashboard at ${url}. The DASHBOARD_URL setting of the server holds this address.`,
      );
    }

    // An agent can send a whole app, and its access is checked before that is read.
    if (pathname === AGENT_PATH) return;
    if (!isPublic) await readUser(request);
    else if (!isRead && !isSmall) throw new Problem(413, "This request is too large.");
  };

  const answerPage = async (request: Request) => {
    const theme = THEMES.find((theme) => request.headers.get("cookie")?.split("; ").includes(`theme=${theme}`));
    const page = await Bun.file(`${pages}/index.html`).text();

    // The page would start in the colors of the system and then change.
    return new Response(theme ? page.replace("<html", `<html data-theme="${theme}"`) : page, {
      headers: { "cache-control": "no-cache", "content-type": "text/html; charset=utf-8" },
    });
  };

  const app = new Elysia()
    .onRequest(async ({ request, set }) => {
      Object.assign(set.headers, SECURITY_HEADERS);
      if (new URL(request.url).pathname.startsWith("/api/")) set.headers["cache-control"] = "no-store";
      await checkAccess(request);
    })
    .onError(Problem, ({ error, status }) =>
      status(error.status, { message: error.message, details: [...error.details] }),
    )
    .onError(APIError, ({ error, status }) =>
      status(error.statusCode as 400, { message: error.body?.message ?? error.message, details: [] }),
    )
    .onError(ValidationError, ({ status }) => status(422, { message: "A value is missing or not valid.", details: [] }))
    .onError(ParseError, ({ status }) =>
      status(400, { message: "The server could not read this request.", details: [] }),
    )
    .onError(NotFound, ({ status }) => status(404, { message: "This page does not exist.", details: [] }))
    .onError(Error, ({ error, status }) => {
      console.error(error);

      return status(500, { message: "The dashboard could not do this. The log of the server says why.", details: [] });
    })
    .get("/api/auth/*", ({ request, server }) => answerAuth({ request, server }))
    .post("/api/auth/*", { parse: "none" }, ({ request, server }) => answerAuth({ request, server }))
    .get("/api/session", async ({ request }) => {
      const found = await findUser(request);

      if (!found) return { status: "signed-out", isNew: !hasAdmins(database) } as const;

      const { sessionId: _, ...user } = found;

      return {
        status: "signed-in",
        user: { ...user, picture: findPicture(database, { userId: user.id }) },
        organizations: listChannels(user),
        locked: listLocked(database, user),
      } as const;
    })
    .get("/api/passkeys", async ({ request }) => {
      const user = await readUser(request);

      checkWhole(user);

      return listPasskeys(database, user.id);
    })
    .get("/api/apps", async ({ request }) => listApps(database, await readUser(request)))
    .get("/api/apps/:id", ({ params }) => {
      const found = findApp(database, params.id);

      if (!found) throw new Problem(404, "The dashboard does not know this app any more. Connect it again in the app.");

      return found;
    })
    .delete("/api/apps/:id", async ({ params, request, server, status }) => {
      const { user, actor } = await openAccount({ request, server });

      checkSelf(user);
      disconnectApp(database, user, params.id, actor);

      return status(204);
    })
    .get("/api/codes/:code", async ({ params, request }) => {
      await readUser(request);

      return findCode(database, params.code);
    })
    .post(
      "/api/codes/:code",
      { body: t.Object({ access: t.UnionEnum(["change", "read", "none"]) }) },
      async ({ params, body, request, server, status }) => {
        const { user, actor } = await openAccount({ request, server });

        checkSelf(user);
        await answerCode(database, params.code, body.access, user, actor);

        return status(204);
      },
    )
    .get("/api/setup/:code", ({ params, status }) => {
      join.checkSetup(params.code);

      return status(204);
    })
    .post(
      "/api/setup/:code/account",
      { body: t.Object({ ...person, email }) },
      async ({ params, body, request, server }) =>
        setCookies(await join.createFirst(params.code, body, readCaller({ request, server }).visitor)),
    )
    .get("/api/invitations/:id", ({ params }) => join.findInvitation(params.id))
    .post("/api/invitations/:id/account", { body: t.Object(person) }, async ({ params, body, request, server }) =>
      setCookies(await join.createMember(params.id, body, readCaller({ request, server }).visitor)),
    )
    .post("/api/invitations/:id/accept", async ({ params, request, server, status }) => {
      const { user, headers, actor } = await openAccount({ request, server });

      checkWhole(user);
      await join.accept(params.id, user.id, headers, actor);

      return status(204);
    })
    .get("/api/account/log", { query: page }, async ({ query, request }) =>
      listAccountLog(database, await readUser(request), query.before),
    )
    .get("/api/account/sessions", async ({ request }) => {
      const user = await readUser(request);

      checkSelf(user);

      return listSessions(database, user);
    })
    .delete("/api/account/sessions", async ({ request, server, status }) => {
      const { user, actor } = await openAccount({ request, server });

      checkSelf(user);
      endOtherSessions(database, user, actor);

      return status(204);
    })
    .delete("/api/account/sessions/:id", async ({ params, request, server, status }) => {
      const { user, actor } = await openAccount({ request, server });

      checkSelf(user);
      endSession(database, user, params.id, actor);

      return status(204);
    })
    .put("/api/account/picture", { body: pictureValues }, async ({ body, request, server }) => {
      const { user, actor } = await openAccount({ request, server });

      checkPicture(user);

      const saved = await savePicture(database, { userId: user.id }, body.picture);

      logAccount(database, { userId: user.id, action: "picture-changed", ...actor });

      return saved;
    })
    .delete("/api/account/picture", async ({ request, server, status }) => {
      const { user, actor } = await openAccount({ request, server });

      checkPicture(user);
      if (removePicture(database, { userId: user.id })) {
        logAccount(database, { userId: user.id, action: "picture-removed", ...actor });
      }

      return status(204);
    })
    .get("/api/pictures/:id", async ({ params, request, set }) => {
      const bytes = readPicture(database, params.id, await readUser(request));

      set.headers["cache-control"] = "private, max-age=31536000, immutable";
      set.headers["Content-Security-Policy"] = "default-src 'none'; sandbox";

      return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png" } });
    })
    .delete("/api/impersonation", async ({ request, server }) => {
      const { user, headers } = await openAccount({ request, server });

      if (!user.impersonator) return setCookies([]);

      const answer = await auth.api.stopImpersonating({ headers, returnHeaders: true }).catch(async () =>
        // Another request of the same browser can be first, and it gave the admin their own session.
        (await findUser(request))
          ? // The own session of the admin is over, so they sign in again.
            auth.api.signOut({ headers, returnHeaders: true })
          : null,
      );

      return setCookies(answer?.headers.getSetCookie() ?? []);
    })
    .get("/api/users", async ({ request, server }) =>
      listUsers(database, (await openServer({ request, server })).userId),
    )
    .delete("/api/users/:id", async ({ params, request, server, status }) => {
      users.remove(await openServer({ request, server }), params.id);

      return status(204);
    })
    .post("/api/users/:id/session", async ({ params, request, server }) =>
      setCookies(await users.impersonate(await openServer({ request, server }), params.id)),
    )
    .post("/api/users/:id/password-link", async ({ params, request, server }) =>
      users.createPasswordLink(await openServer({ request, server }), params.id),
    )
    .delete("/api/users/:id/two-steps", async ({ params, request, server, status }) => {
      users.turnOffTwoSteps(await openServer({ request, server }), params.id);

      return status(204);
    })
    .put("/api/users/:id/admin", async ({ params, request, server, status }) => {
      users.makeAdmin(await openServer({ request, server }), params.id);

      return status(204);
    })
    .delete("/api/users/:id/admin", async ({ params, request, server, status }) => {
      users.removeAdmin(await openServer({ request, server }), params.id);

      return status(204);
    })
    .put("/api/users/:id/block", async ({ params, request, server, status }) => {
      users.block(await openServer({ request, server }), params.id);

      return status(204);
    })
    .delete("/api/users/:id/block", async ({ params, request, server, status }) => {
      users.unblock(await openServer({ request, server }), params.id);

      return status(204);
    })
    .get("/api/log", { query: page }, async ({ query, request, server }) => {
      await openServer({ request, server });

      return listServerLog(database, query.before);
    })
    .get("/api/organizations", async ({ request, server }) => {
      await openServer({ request, server });

      return listOrganizations(database).map((organization) => ({
        ...organization,
        channels: countChannels(organization.slug),
      }));
    })
    .post("/api/organizations", { body: nameValues }, async ({ body, request, server }) =>
      createOrganization(database, (await openServer({ request, server })).actor, body.name),
    )
    .put("/api/organizations/:slug", { body: nameValues }, async ({ params, body, request, server, status }) => {
      renameOrganization(
        database,
        await openOrganization({ request, server }, params.slug, "edit-organization"),
        body.name,
      );

      return status(204);
    })
    .delete("/api/organizations/:slug", async ({ params, request, server, status }) => {
      const { actor } = await openServer({ request, server });

      // The server adds the organizations from the settings again when it starts.
      if (countChannels(params.slug) > 0) {
        throw new Problem(409, "This organization still has channels. Remove them from CHANNELS first.");
      }

      deleteOrganization(database, actor, params.slug);

      return status(204);
    })
    .put("/api/organizations/:slug/picture", { body: pictureValues }, async ({ params, body, request, server }) => {
      const { organizationId, actor } = await openOrganization({ request, server }, params.slug, "edit-organization");
      const saved = await savePicture(database, { organizationId }, body.picture);

      logOrganization(database, { organizationId, action: "picture-changed", ...actor });

      return saved;
    })
    .delete("/api/organizations/:slug/picture", async ({ params, request, server, status }) => {
      const { organizationId, actor } = await openOrganization({ request, server }, params.slug, "edit-organization");

      if (removePicture(database, { organizationId })) {
        logOrganization(database, { organizationId, action: "picture-removed", ...actor });
      }

      return status(204);
    })
    .get("/api/organizations/:slug/people", async ({ params, request, server }) => {
      const { organizationId, role, userId } = await openOrganization({ request, server }, params.slug);

      return { role, ...listPeople(database, organizationId, { role, userId }) };
    })
    .post(
      "/api/organizations/:slug/invitations",
      { body: t.Object({ email, role }) },
      async ({ params, body, request, server }) =>
        invite(database, await openOrganization({ request, server }, params.slug, "invite"), body),
    )
    .delete("/api/organizations/:slug/invitations/:id", async ({ params, request, server, status }) => {
      cancelInvitation(database, await openOrganization({ request, server }, params.slug, "invite"), params.id);

      return status(204);
    })
    .put(
      "/api/organizations/:slug/members/:id/role",
      { body: t.Object({ role }) },
      async ({ params, body, request, server, status }) => {
        const viewer = await openOrganization({ request, server }, params.slug, "manage-people");

        changeRole(database, viewer, params.id, body.role);

        return status(204);
      },
    )
    .delete("/api/organizations/:slug/members/:id", async ({ params, request, server, status }) => {
      removeMember(database, await openOrganization({ request, server }, params.slug, "manage-people"), params.id);

      return status(204);
    })
    .post("/api/organizations/:slug/roles", { body: roleValues }, async ({ params, body, request, server, status }) => {
      createRole(database, await openOrganization({ request, server }, params.slug, "manage-roles"), body);

      return status(204);
    })
    .put(
      "/api/organizations/:slug/roles/:id",
      { body: roleValues },
      async ({ params, body, request, server, status }) => {
        updateRole(database, await openOrganization({ request, server }, params.slug, "manage-roles"), params.id, body);

        return status(204);
      },
    )
    .delete("/api/organizations/:slug/roles/:id", async ({ params, request, server, status }) => {
      deleteRole(database, await openOrganization({ request, server }, params.slug, "manage-roles"), params.id);

      return status(204);
    })
    .get("/api/organizations/:slug/log", { query: page }, async ({ params, query, request, server }) => {
      const { organizationId } = await openOrganization({ request, server }, params.slug, "read-log");

      return listOrganizationLog(database, organizationId, query.before);
    })
    .get("/api/organizations/:slug/sso", async ({ params, request, server }) =>
      sso.read(await openSso({ request, server }, params.slug), params.slug),
    )
    .put("/api/organizations/:slug/sso", { body: ssoValues }, async ({ params, body, request, server, status }) => {
      await sso.save(await openSso({ request, server }, params.slug), body);

      return status(204);
    })
    .delete("/api/organizations/:slug/sso", async ({ params, request, server, status }) => {
      await sso.remove(await openSso({ request, server }, params.slug));

      return status(204);
    })
    .post("/api/organizations/:slug/sso/proof", async ({ params, request, server, status }) => {
      await sso.prove(await openSso({ request, server }, params.slug));

      return status(204);
    })
    .put(
      "/api/organizations/:slug/sso/required",
      { body: t.Object({ isRequired: t.Boolean() }) },
      async ({ params, body, request, server, status }) => {
        await sso.setRequired(await openSso({ request, server }, params.slug), body.isRequired);

        return status(204);
      },
    )
    .get("/api/organizations/:slug/webhooks", async ({ params, request, server }) =>
      webhooks.list(await openWebhooks({ request, server }, params.slug)),
    )
    .post("/api/organizations/:slug/webhooks", { body: webhookValues }, async ({ params, body, request, server }) =>
      webhooks.create(await openWebhooks({ request, server }, params.slug), body),
    )
    .put(
      "/api/organizations/:slug/webhooks/:id",
      { body: webhookValues },
      async ({ params, body, request, server, status }) => {
        await webhooks.update(await openWebhooks({ request, server }, params.slug), params.id, body);

        return status(204);
      },
    )
    .delete("/api/organizations/:slug/webhooks/:id", async ({ params, request, server, status }) => {
      await webhooks.remove(await openWebhooks({ request, server }, params.slug), params.id);

      return status(204);
    })
    .put(
      "/api/organizations/:slug/webhooks/:id/on",
      { body: t.Object({ isOn: t.Boolean() }) },
      async ({ params, body, request, server, status }) => {
        await webhooks.turn(await openWebhooks({ request, server }, params.slug), params.id, body.isOn);

        return status(204);
      },
    )
    .post("/api/organizations/:slug/webhooks/:id/secret", async ({ params, request, server }) =>
      webhooks.replaceSecret(await openWebhooks({ request, server }, params.slug), params.id),
    )
    .get("/api/organizations/:slug/webhooks/:id/deliveries", async ({ params, request, server }) =>
      webhooks.listDeliveries(await openWebhooks({ request, server }, params.slug), params.id),
    )
    .post("/api/organizations/:slug/webhooks/:id/deliveries", async ({ params, request, server }) =>
      webhooks.test(await openWebhooks({ request, server }, params.slug), params.slug, params.id),
    )
    .post("/api/organizations/:slug/webhooks/:id/deliveries/:delivery", async ({ params, request, server }) =>
      webhooks.sendAgain(await openWebhooks({ request, server }, params.slug), params.id, params.delivery),
    )
    .get("/api/channels/:name", async ({ params, request, server }) => {
      const { channel, role } = await openChannel({ request, server }, params.name);

      return { role, ...(await channel.read()) };
    })
    .get("/api/channels/:name/icon", async ({ params, request, server, set, status }) => {
      const { channel } = await openChannel({ request, server }, params.name);
      const icon = await channel.readIcon();

      set.headers["cache-control"] = "private, max-age=300";
      // An SVG can hold a script, and someone could open its address as a page.
      set.headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

      return icon
        ? new Response(new Uint8Array(icon.bytes), { headers: { "content-type": Bun.file(icon.path).type } })
        : status(204);
    })
    .put(
      "/api/channels/:name/live",
      { body: t.Object({ revision: t.String() }) },
      async ({ params, body, request, server }) => {
        const open = () => openChannel({ request, server }, params.name, "make-live");
        const { channel, actor } = await open();

        return channel.makeLive(body.revision, actor, open);
      },
    )
    .delete("/api/channels/:name/live", async ({ params, request, server, status }) => {
      const open = () => openChannel({ request, server }, params.name, "turn-off");
      const { channel, actor } = await open();

      await channel.turnOff(actor, open);

      return status(204);
    })
    .post(
      "/api/channels/:name/versions",
      {
        body: t.Object({
          version: t.String({ pattern: VERSION.source }),
          // A form with one file sends one text in place of a list.
          paths: t.Union([t.Array(t.String()), t.String()]),
          files: t.Files(),
        }),
      },
      async ({ params, body, request, server }) => {
        const open = () => openChannel({ request, server }, params.name, "upload");
        const { channel, actor } = await open();
        const paths = [body.paths].flat();

        if (paths.length !== body.files.length) throw new Problem(400, "The upload is not complete. Try again.");

        const files = await Promise.all(
          body.files.map(async (file, index) => ({ path: paths[index] ?? "", bytes: await file.bytes() })),
        );

        return channel.upload(body.version, files, actor, open);
      },
    )
    .post(
      "/reports/:name",
      {
        body: t.Object({
          id: t.String(),
          api: t.Literal(1),
          version: t.String({ pattern: VERSION.source }),
          outcome: t.Union([t.Literal("opened"), t.Literal("failed")]),
        }),
      },
      ({ params, body: { id, version, outcome }, status }) => {
        const channel = channels.find((channel) => channel.name === params.name && channel.id === id);

        if (!channel) throw new Problem(404, "This app has no channel with this name.");

        // It can look for the version in the storage, and the device does not wait for that.
        channel.report(version, outcome).catch((error: unknown) => {
          console.error(error);
        });

        return status(204);
      },
    )
    .get("/assets/*", async ({ params, set }) => {
      const file = Bun.file(`${pages}/assets/${params["*"]}`);

      if (!/^[\w.-]+$/.test(params["*"]) || !(await file.exists())) throw new Problem(404, "This file does not exist.");

      set.headers["cache-control"] = "public, max-age=31536000, immutable";

      return file;
    })
    .all(AGENT_PATH, { parse: "none" }, ({ request, server }) => {
      keepOpen({ request, server });

      return answerAgent(request, readCaller({ request, server }).visitor);
    })
    .get(DISCOVERY_PATHS[0], ({ request, server }) => auth.handler(addAddress({ request, server })))
    .get(DISCOVERY_PATHS[1], ({ request, server }) => auth.handler(addAddress({ request, server })))
    .get(DISCOVERY_PATHS[2], ({ request, server }) => auth.handler(addAddress({ request, server })))
    .get("/", ({ request }) => answerPage(request))
    .get(CONNECT_PATH, ({ request }) => answerPage(request));

  return { app, join };
};

export type App = ReturnType<typeof createApp>["app"];
