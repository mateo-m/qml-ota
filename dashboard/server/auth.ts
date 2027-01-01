import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { twoFactor } from "better-auth/plugins/two-factor";
import { organization } from "better-auth/plugins/organization";

import { PASSWORD } from "../shared/limits.ts";
import { endImpersonations } from "./accounts.ts";
import type { Database } from "./database.ts";
import { logAccount } from "./log.ts";
import { ADDRESS_HEADER, readVisitor } from "./visitor.ts";

/**
 * The rest of Better Auth is closed. Some of it shows data to every member, such as the ids of open invitations.
 * The organizations have routes of their own, which check more and write the log.
 */
const SIGNED_OUT_ROUTES = [
  "POST /sign-in/email",
  "POST /sign-out",
  "POST /request-password-reset",
  "POST /reset-password",
  "POST /two-factor/verify-totp",
  "POST /two-factor/verify-backup-code",
  "GET /passkey/generate-authenticate-options",
  "POST /passkey/verify-authentication",
];

const SIGNED_IN_ROUTES = [
  "POST /change-password",
  "POST /two-factor/enable",
  "POST /two-factor/disable",
  "POST /two-factor/generate-backup-codes",
  "GET /passkey/generate-register-options",
  "POST /passkey/verify-registration",
  "POST /passkey/update-passkey",
  "POST /passkey/delete-passkey",
];

export const AUTH_PATH = "/api/auth";

const addPath = (route: string) => route.replace(" ", ` ${AUTH_PATH}`);

/** Each one is a method and a path, such as `POST /api/auth/sign-out`. */
export const SIGNED_OUT_AUTH: ReadonlySet<string> = new Set(SIGNED_OUT_ROUTES.map(addPath));

export const AUTH: ReadonlySet<string> = new Set([...SIGNED_OUT_AUTH, ...SIGNED_IN_ROUTES.map(addPath)]);

const SESSION_SECONDS = 7 * 24 * 60 * 60;

/** A server admin stays in the account of another person for at most one hour. */
const IMPERSONATION_SECONDS = 60 * 60;

const GUESSES = { window: 10 * 60, max: 10 };

type Options = {
  readonly database: Database;
  /** The address that people open in the browser, without a slash at the end. */
  readonly url: string;
  readonly secret: string;
};

export const createAuth = ({ database, url, secret }: Options) =>
  betterAuth({
    appName: "qml-ota",
    baseURL: url,
    secret,
    database: drizzleAdapter(database, { provider: "sqlite" }),
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD.minLength,
      maxPasswordLength: PASSWORD.maxLength,
      revokeSessionsOnPasswordReset: true,
      // The dashboard sends no email, so the person who runs the server passes the link on.
      sendResetPassword: async ({ user, token }, request) => {
        logAccount(database, { userId: user.id, action: "reset-asked", ...(request && readVisitor(request.headers)) });
        console.info(`New password for ${user.email}, for one hour: ${url}/?reset=${token}`);
      },
      onPasswordReset: async ({ user }, request) => {
        endImpersonations(database, user.id);
        logAccount(database, {
          userId: user.id,
          action: "password-reset",
          person: user.name,
          email: user.email,
          ...(request && readVisitor(request.headers)),
        });
      },
    },
    session: { expiresIn: SESSION_SECONDS, disableSessionRefresh: true },
    rateLimit: {
      enabled: true,
      customRules: {
        "/sign-in/email": GUESSES,
        "/change-password": GUESSES,
        "/request-password-reset": GUESSES,
        "/reset-password": GUESSES,
        "/two-factor/*": GUESSES,
      },
    },
    advanced: {
      defaultCookieAttributes: { sameSite: "strict" },
      ipAddress: { ipAddressHeaders: [ADDRESS_HEADER] },
    },
    plugins: [
      twoFactor(),
      // A passkey takes the place of the password and the code, so the device has to check that it is the person.
      passkey({ authenticatorSelection: { residentKey: "required", userVerification: "required" } }),
      organization({
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        membershipLimit: Number.POSITIVE_INFINITY,
      }),
      admin({
        impersonationSessionDuration: IMPERSONATION_SECONDS,
        bannedUserMessage: "This account is blocked. Ask an admin of the server.",
      }),
    ],
  });

export type Auth = ReturnType<typeof createAuth>;
