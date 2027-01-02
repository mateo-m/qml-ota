import { eq, type SQL } from "drizzle-orm";

import { WRITE } from "../../src/access.js";
import { endImpersonations, listPasskeys } from "./accounts.ts";
import { endOtherAccess, findConnection, setConsentOrganization } from "./apps.ts";
import { APP_AUTH, type Auth, AUTH_PATH } from "./auth.ts";
import type { Database } from "./database.ts";
import { logAccount } from "./log.ts";
import { passkey, user, verification } from "./schema.ts";
import { readVisitor } from "./visitor.ts";

type Person = { readonly id: string; readonly name: string; readonly email: string };

type Values = {
  readonly id?: string;
  readonly email?: string;
  readonly name?: string;
  readonly twoFactorRedirect?: boolean;
  readonly response?: { readonly id?: string };
  readonly accept?: boolean;
  readonly oauth_query?: string;
};

const SIGN_INS: Partial<Record<string, string>> = {
  "/sign-in/email": "password",
  "/two-factor/verify-totp": "code",
  "/two-factor/verify-backup-code": "backup-code",
  "/passkey/verify-authentication": "passkey",
};

const CHANGES = {
  "/sign-out": "signed-out",
  "/change-password": "password-changed",
  "/two-factor/disable": "two-steps-off",
  "/two-factor/generate-backup-codes": "backup-codes-created",
} as const;

const isChange = (path: string): path is keyof typeof CHANGES => Object.hasOwn(CHANGES, path);

const readValues = async (message: Request | Response) =>
  ((await message
    .clone()
    .json()
    .catch(() => null)) ?? {}) as Values;

/** Passes a request on to Better Auth, and writes down what it did to an account. */
export const createAuthLog = (auth: Auth, database: Database) => {
  const findPerson = (by: SQL) =>
    database.select({ id: user.id, name: user.name, email: user.email }).from(user).where(by).get();

  /** After the password and before the code, only this cookie says who it is. */
  const findWaiting = (request: Request) => {
    const cookie = /(?:^|; )(?:__Secure-)?better-auth\.two_factor=([^;.]+)\./.exec(request.headers.get("cookie") ?? "");
    const waiting = database
      .select({ userId: verification.value })
      .from(verification)
      .where(eq(verification.identifier, cookie?.[1] ?? ""))
      .get();

    return waiting && findPerson(eq(user.id, waiting.userId));
  };

  const findSigningIn = (path: string, request: Request, { email, response }: Values) => {
    if (path === "/sign-in/email") return findPerson(eq(user.email, String(email).toLowerCase()));
    if (path !== "/passkey/verify-authentication") return findWaiting(request);

    const known = database
      .select({ userId: passkey.userId })
      .from(passkey)
      .where(eq(passkey.credentialID, String(response?.id)))
      .get();

    return known && findPerson(eq(user.id, known.userId));
  };

  const logPasskey = (
    path: string,
    person: Person,
    before: ReturnType<typeof listPasskeys>,
    id: string | undefined,
  ) => {
    const after = listPasskeys(database, person.id);
    const find = (list: typeof before) => list.find((known) => known.id === id)?.name ?? null;
    const shared = { userId: person.id, person: person.name, email: person.email };

    switch (path) {
      case "/passkey/verify-registration":
        return { ...shared, action: "passkey-added", subject: find(after) } as const;
      case "/passkey/update-passkey":
        return { ...shared, action: "passkey-renamed", subject: find(after), before: find(before) } as const;
      case "/passkey/delete-passkey":
        return { ...shared, action: "passkey-removed", subject: find(before) } as const;
      default:
        return null;
    }
  };

  return async (request: Request) => {
    const { pathname } = new URL(request.url);
    const path = pathname.slice(AUTH_PATH.length);

    if (request.method === "GET" || APP_AUTH.has(`${request.method} ${pathname}`)) return auth.handler(request);

    const visitor = readVisitor(request.headers);
    const values = await readValues(request);
    const current = await auth.api.getSession({ headers: request.headers });
    const signedIn = current?.user;
    const viewer = current && { id: current.user.id, ssoOrganizationId: current.session.ssoOrganizationId ?? null };
    const signingIn = signedIn && path.startsWith("/two-factor/") ? undefined : findSigningIn(path, request, values);
    const passkeys = signedIn ? listPasskeys(database, signedIn.id) : [];
    const clientId = new URLSearchParams(values.oauth_query).get("client_id") ?? "";

    if (viewer && path === "/oauth2/consent") await endOtherAccess(database, clientId, viewer);

    const answer = await auth.handler(request);
    const actor = signedIn && { userId: signedIn.id, person: signedIn.name, email: signedIn.email, ...visitor };
    const detail = SIGN_INS[path];

    if (actor && answer.ok && path === "/two-factor/verify-totp") {
      logAccount(database, { action: "two-steps-on", ...actor });
    } else if (detail && signingIn) {
      const { id: userId, name: person, email } = signingIn;

      if (answer.status === 401) logAccount(database, { userId, action: "sign-in-failed", detail, ...visitor });
      else if (answer.ok && !(await readValues(answer)).twoFactorRedirect) {
        logAccount(database, { userId, action: "signed-in", detail, person, email, ...visitor });
      }
    } else if (actor && answer.ok && isChange(path)) {
      if (path === "/change-password") endImpersonations(database, actor.userId);
      logAccount(database, { action: CHANGES[path], ...actor });
    } else if (viewer && actor && answer.ok && path === "/oauth2/consent") {
      await setConsentOrganization(database, clientId, viewer);

      const connection = values.accept ? findConnection(database, clientId, actor.userId) : null;

      if (connection) {
        const detail = connection.scopes.includes(WRITE) ? "change" : "read";

        logAccount(database, { action: "app-connected", subject: connection.app, detail, ...actor });
      }
    } else if (signedIn && answer.ok) {
      const entry = logPasskey(path, signedIn, passkeys, values.id ?? (await readValues(answer)).id);

      if (entry) logAccount(database, { ...entry, ...visitor });
    }

    return answer;
  };
};
