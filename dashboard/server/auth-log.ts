import { eq, type SQL } from "drizzle-orm";

import { WRITE } from "../../src/access.js";
import { endImpersonations, listPasskeys } from "./accounts.ts";
import {
  endOtherAccess,
  findConnection,
  hasSameRights,
  listCodes,
  selectSameReach,
  setConsentOrganization,
} from "./apps.ts";
import { APP_AUTH, type Auth, AUTH_PATH } from "./auth.ts";
import { type Database, runTogether } from "./database.ts";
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

/** After the password and before the code, only this cookie says who it is. */
const readSecondStep = (request: Request) =>
  /(?:^|; )(?:__Secure-)?better-auth\.two_factor=([^;.]+)\./.exec(request.headers.get("cookie") ?? "")?.[1];

/** Passes a request on to Better Auth, and writes down what it did to an account. */
export const createAuthLog = (auth: Auth, database: Database) => {
  const findPerson = (by: SQL) =>
    database.select({ id: user.id, name: user.name, email: user.email }).from(user).where(by).get();

  const findWaiting = (request: Request) => {
    const waiting = database
      .select({ userId: verification.value })
      .from(verification)
      .where(eq(verification.identifier, readSecondStep(request) ?? ""))
      .get();

    return waiting && findPerson(eq(user.id, waiting.userId));
  };

  /** The session that is open would take the code for itself, and the way in through the provider would get nothing. */
  const leaveSession = async (request: Request) => {
    const identifier = readSecondStep(request);
    const [first] = identifier
      ? await database
          .select({ id: verification.id })
          .from(verification)
          .where(eq(verification.identifier, `sso-${identifier}`))
      : [];

    if (!first) return request;

    const { name } = (await auth.$context).authCookies.sessionToken;
    const headers = new Headers(request.headers);
    const cookies = (headers.get("cookie") ?? "").split("; ").filter((cookie) => !cookie.startsWith(`${name}=`));

    headers.set("cookie", cookies.join("; "));

    return new Request(request, { headers });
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

  return async (original: Request) => {
    const { pathname } = new URL(original.url);
    const path = pathname.slice(AUTH_PATH.length);

    if (original.method === "GET" || APP_AUTH.has(`${original.method} ${pathname}`)) return auth.handler(original);

    const request = path.startsWith("/two-factor/verify-") ? await leaveSession(original) : original;
    const visitor = readVisitor(request.headers);
    const values = await readValues(request);
    const current = await auth.api.getSession({ headers: request.headers });
    const signedIn = current?.user;
    const viewer = current && { id: current.user.id, ssoOrganizationId: current.session.ssoOrganizationId ?? null };
    const signingIn = signedIn && path.startsWith("/two-factor/") ? undefined : findSigningIn(path, request, values);
    const passkeys = signedIn ? listPasskeys(database, signedIn.id) : [];
    const clientId = new URLSearchParams(values.oauth_query).get("client_id") ?? "";

    const isConsent = path === "/oauth2/consent" && values.accept === true;
    // Better Auth writes the consent itself, and after that nobody can see what the app opened before.
    const [before] = viewer && isConsent ? await selectSameReach(database, clientId, viewer) : [];
    // The new code comes with the answer, and nothing else tells it from the older ones of this session.
    const olderCodes = viewer && isConsent ? await listCodes(database, viewer.id, clientId) : [];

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
    } else if (viewer && actor && answer.ok && isConsent) {
      const isSameReach = hasSameRights(before, findConnection(database, clientId, actor.userId));

      await runTogether(database, [
        ...endOtherAccess(database, clientId, viewer, { sessionId: current.session.id, olderCodes, isSameReach }),
        setConsentOrganization(database, clientId, viewer, isSameReach),
      ]);

      const connection = findConnection(database, clientId, actor.userId);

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
