import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { Elysia, NotFound, ParseError, t, ValidationError } from "elysia";

import { VERSION } from "../../src/publish.js";
import { NAME, PASSWORD, ROLE_NAME } from "../shared/limits.ts";
import { ABILITIES, type Ability } from "../shared/permissions.ts";
import { THEMES } from "../shared/themes.ts";
import { listPasskeys } from "./accounts.ts";
import { AUTH, createAuth, SIGNED_OUT_AUTH } from "./auth.ts";
import { createAuthLog } from "./auth-log.ts";
import type { Channel } from "./channel.ts";
import { countReport, type Database } from "./database.ts";
import { createJoin } from "./join.ts";
import { type Actor, listAccountLog, listOrganizationLog, listServerLog, logAccount, logOrganization } from "./log.ts";
import { cancelInvitation, changeRole, invite, removeMember } from "./members.ts";
import {
  addOrganizations,
  createOrganization,
  deleteOrganization,
  listAccess,
  listOrganizations,
  listPeople,
  removeUsersWithoutOrganization,
  renameOrganization,
} from "./organizations.ts";
import { findPicture, readPicture, removePicture, savePicture } from "./pictures.ts";
import { Problem } from "./problem.ts";
import { createRole, deleteRole, updateRole } from "./roles.ts";
import { type Admin, createUsers, findImpersonator, hasAdmins, listUsers } from "./users.ts";
import { session } from "./schema.ts";
import { ADDRESS_HEADER, readVisitor } from "./visitor.ts";

/** The largest body of a request that needs no session. */
const PUBLIC_BYTES = 4096;

const SIGNED_OUT = [
  /^GET \/api\/(session|(setup|invitations)\/[^/]+)$/,
  /^POST \/api\/(setup|invitations)\/[^/]+\/account$/,
];

const name = t.String({ ...NAME, pattern: String.raw`\S` });

const person = { name, password: t.String(PASSWORD) };

const email = t.String({ format: "email" });

const role = t.String(ROLE_NAME);

const roleValues = t.Object({
  name: role,
  abilities: t.Array(t.UnionEnum(ABILITIES), { uniqueItems: true }),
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

type AddressReader = { readonly requestIP: (request: Request) => { readonly address: string } | null };

// A proxy adds the address that it saw at the end. Without a proxy a visitor can invent this header, and then only the slow check of a password holds them back.
const getAddress = (request: Request, server: AddressReader | null) =>
  request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? server?.requestIP(request)?.address ?? "";

type Call = { readonly request: Request; readonly server: AddressReader | null };

const readCaller = ({ request, server }: Call) => {
  const headers = new Headers(request.headers);

  headers.set(ADDRESS_HEADER, getAddress(request, server));

  return { headers, visitor: readVisitor(headers) };
};

const setCookies = (cookies: readonly string[]) =>
  new Response(null, { status: 204, headers: cookies.map((cookie): [string, string] => ["set-cookie", cookie]) });

type Options = {
  readonly database: Database;
  readonly url: string;
  readonly secret: string;
  readonly channels: readonly Channel[];
  /** The folder with the built pages. */
  readonly pages: string;
};

export const createApp = ({ database, url, secret, channels, pages }: Options) => {
  addOrganizations(database, [...new Set(channels.map(({ organization }) => organization))]);
  // A server that stops in the middle of a sign-up leaves an account that can do nothing.
  removeUsersWithoutOrganization(database);

  const auth = createAuth({ database, url, secret });
  const join = createJoin(auth, database);
  const users = createUsers(auth, database, url);
  const handleAuth = createAuthLog(auth, database);

  const findUser = async (request: Request) => {
    const found = await auth.api.getSession({ headers: request.headers });

    if (!found) return null;

    const { user } = found;
    const { id, impersonatedBy } = found.session;
    const impersonator = impersonatedBy ? findImpersonator(database, impersonatedBy) : null;

    // The session of the admin ends at once when they are blocked, and this one has to end with it.
    if (impersonatedBy && !impersonator) {
      database.delete(session).where(eq(session.id, id)).run();

      return null;
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      hasTwoSteps: user.twoFactorEnabled === true,
      isAdmin: user.role === "admin" && !impersonator,
      impersonator,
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

  const openServer = async (call: Call): Promise<Admin> => {
    const { user, actor, headers } = await openAccount(call);

    if (!user.isAdmin) throw new Problem(403, "Only a server admin can do this.");

    return { userId: user.id, actor, headers };
  };

  /** The organization, the person who asks, and what they can do in it. */
  const openMembership = async (call: Call, slug: string | undefined, missing: string, ability?: Ability) => {
    const { user, actor } = await openAccount(call);
    const membership = listAccess(database, user).find((membership) => membership.slug === slug);

    if (!membership) throw new Problem(404, missing);
    if (ability && !membership.role.abilities.includes(ability)) {
      throw new Problem(403, "Your role does not allow this. Ask an admin of your organization.");
    }

    return { userId: user.id, actor, organizationId: membership.id, role: membership.role };
  };

  const openOrganization = (call: Call, slug: string, ability?: Ability) =>
    openMembership(call, slug, "This organization does not exist, or you are not in it.", ability);

  const countChannels = (slug: string) => channels.filter(({ organization }) => organization === slug).length;

  const openChannel = async (call: Call, name: string, ability?: Ability) => {
    const missing = "This channel does not exist, or you cannot see it.";
    const channel = channels.find((channel) => channel.name === name);
    const membership = await openMembership(call, channel?.organization, missing, ability);

    if (!channel) throw new Problem(404, missing);

    return { channel, ...membership };
  };

  const answerAuth = async ({ request, server }: Call) => {
    if (!AUTH.has(`${request.method} ${new URL(request.url).pathname}`)) throw new NotFound();
    if ((await findUser(request))?.impersonator) {
      throw new Problem(
        403,
        "Only the person themselves can change how they sign in. Go back to your own account first.",
      );
    }

    return handleAuth(new Request(request, { headers: readCaller({ request, server }).headers }));
  };

  const checkAccess = async (request: Request) => {
    const { pathname } = new URL(request.url);
    const isSmall = Number(request.headers.get("content-length") ?? Number.POSITIVE_INFINITY) <= PUBLIC_BYTES;
    const isRead = request.method === "GET" || request.method === "HEAD";
    const route = `${request.method} ${pathname}`;
    const isPublic =
      !pathname.startsWith("/api/") || SIGNED_OUT_AUTH.has(route) || SIGNED_OUT.some((known) => known.test(route));

    // The cookie alone does not prove which page sent a change.
    if (!isRead && pathname.startsWith("/api/") && request.headers.get("origin") !== url) {
      throw new Problem(
        403,
        `Open the dashboard at ${url}. The DASHBOARD_URL setting of the server holds this address.`,
      );
    }

    if (!isPublic) await readUser(request);
    else if (!isRead && !isSmall) throw new Problem(413, "This request is too large.");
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
      const user = await findUser(request);

      if (!user) return { status: "signed-out", isNew: !hasAdmins(database) } as const;

      return {
        status: "signed-in",
        user: { ...user, picture: findPicture(database, { userId: user.id }) },
        organizations: listAccess(database, user).map((membership) => ({
          ...membership,
          channels: channels
            .filter(({ organization }) => organization === membership.slug)
            .map(({ name, id }) => ({ name, id })),
        })),
      } as const;
    })
    .get("/api/passkeys", async ({ request }) => listPasskeys(database, (await readUser(request)).id))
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

      await join.accept(params.id, user.id, headers, actor);

      return status(204);
    })
    .get("/api/account/log", { query: page }, async ({ query, request }) =>
      listAccountLog(database, await readUser(request), query.before),
    )
    .put("/api/account/picture", { body: pictureValues }, async ({ body, request, server }) => {
      const { user, actor } = await openAccount({ request, server });
      const saved = await savePicture(database, { userId: user.id }, body.picture);

      logAccount(database, { userId: user.id, action: "picture-changed", ...actor });

      return saved;
    })
    .delete("/api/account/picture", async ({ request, server, status }) => {
      const { user, actor } = await openAccount({ request, server });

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
      const own = channels.filter(({ organization }) => organization === params.slug).map(({ name }) => name);

      return listOrganizationLog(database, { id: organizationId, channels: own }, query.before);
    })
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
        const { channel, actor } = await openChannel({ request, server }, params.name, "make-live");

        return channel.makeLive(body.revision, actor);
      },
    )
    .delete("/api/channels/:name/live", async ({ params, request, server, status }) => {
      const { channel, actor } = await openChannel({ request, server }, params.name, "turn-off");

      await channel.turnOff(actor);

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
        const { channel, actor } = await openChannel({ request, server }, params.name, "upload");
        const paths = [body.paths].flat();

        if (paths.length !== body.files.length) throw new Problem(400, "The upload is not complete. Try again.");

        const files = await Promise.all(
          body.files.map(async (file, index) => ({ path: paths[index] ?? "", bytes: await file.bytes() })),
        );

        return channel.upload(body.version, files, actor);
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

        countReport(database, { channel: channel.name, version, outcome });

        return status(204);
      },
    )
    .get("/assets/*", async ({ params, set }) => {
      const file = Bun.file(`${pages}/assets/${params["*"]}`);

      if (!/^[\w.-]+$/.test(params["*"]) || !(await file.exists())) throw new Problem(404, "This file does not exist.");

      set.headers["cache-control"] = "public, max-age=31536000, immutable";

      return file;
    })
    .get("/", async ({ request, set }) => {
      const theme = THEMES.find((theme) => request.headers.get("cookie")?.split("; ").includes(`theme=${theme}`));
      const page = await Bun.file(`${pages}/index.html`).text();

      set.headers["cache-control"] = "no-cache";
      set.headers["content-type"] = "text/html; charset=utf-8";

      // The page would start in the colors of the system and then change.
      return theme ? page.replace("<html", `<html data-theme="${theme}"`) : page;
    });

  return { app, join };
};

export type App = ReturnType<typeof createApp>["app"];
