import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import { DEVICE_CODE_GRANT_TYPE, oauthDeviceAuthorization } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { jwt } from "better-auth/plugins/jwt";
import { twoFactor } from "better-auth/plugins/two-factor";
import { organization } from "better-auth/plugins/organization";

import { PASSWORD } from "../shared/limits.ts";
import { AGENT_PATH, READ, STAY, WRITE } from "../../src/access.js";
import { endImpersonations } from "./accounts.ts";
import { disconnectApps, findConnection, SSO_CLAIM } from "./apps.ts";
import type { Database } from "./database.ts";
import { logAccount } from "./log.ts";
import type { Outside } from "./outside.ts";
import { createSsoSignIn } from "./sso-sign-in.ts";
import type { Vault } from "./vault.ts";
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
  "POST /sso/start",
  "GET /sso/link",
  "POST /sso/cancel",
];

/** An app such as an AI agent uses these, from its own server or from the computer of the person. */
const APP_ROUTES = [
  "GET /oauth2/authorize",
  "POST /oauth2/register",
  "POST /oauth2/token",
  "POST /oauth2/revoke",
  // An app on a computer without a browser. `/device/token` stays closed, because it gives the whole session of a person.
  "POST /device/code",
];

/** These change how a person signs in, or need their account as a whole. */
const OWN_ROUTES = [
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

export const APP_AUTH: ReadonlySet<string> = new Set(APP_ROUTES.map(addPath));

/** An app looks here to find out how it gets access. */
export const DISCOVERY_PATHS = [
  `/.well-known/oauth-protected-resource${AGENT_PATH}`,
  "/.well-known/oauth-protected-resource",
  `/.well-known/oauth-authorization-server${AUTH_PATH}`,
] as const;

/** The page where a person connects an app. */
export const CONNECT_PATH = "/connect";

export const OWN_AUTH: ReadonlySet<string> = new Set(OWN_ROUTES.map(addPath));

/** The identity provider of an organization sends the person back to an address with the name of the organization. */
export const SSO_CALLBACK = /^GET \/api\/auth\/sso\/callback\/[^/]+$/;

export const AUTH: ReadonlySet<string> = new Set([
  ...SIGNED_OUT_AUTH,
  ...APP_AUTH,
  ...OWN_AUTH,
  ...["POST /oauth2/consent", "POST /sso/link"].map(addPath),
]);

const SESSION_SECONDS = 7 * 24 * 60 * 60;

/** A server admin stays in the account of another person for at most one hour. */
const IMPERSONATION_SECONDS = 60 * 60;

const GUESSES = { window: 10 * 60, max: 10 };

type Options = {
  readonly database: Database;
  /** The address that people open in the browser, without a slash at the end. */
  readonly url: string;
  readonly secret: string;
  readonly vault: Vault;
  readonly outside: Outside;
};

export const createAuth = ({ database, url, secret, vault, outside }: Options) =>
  betterAuth({
    appName: "Quilm",
    baseURL: url,
    secret,
    database: drizzleAdapter(database, { provider: "sqlite" }),
    telemetry: { enabled: false },
    onAPIError: { errorURL: `${url}${CONNECT_PATH}` },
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
        disconnectApps(database, user.id);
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
        "/device/code": { window: 60, max: 10 },
        // The people of a company often share one address.
        "/sso/*": { window: 60, max: 60 },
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
      createSsoSignIn({ database, vault, outside, url }),
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: `${url}${AGENT_PATH}`,
        // The person signs in and decides on the same page.
        loginPage: CONNECT_PATH,
        consentPage: CONNECT_PATH,
        scopes: [READ, WRITE, STAY],
        grantTypes: ["authorization_code", "refresh_token", DEVICE_CODE_GRANT_TYPE],
        // An agent has no account here before a person connects it.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Most agents wait on the computer of the person, and do not say so.
        clientRegistrationDefaultApplicationType: "infer",
        // Agents on one computer share a connection, and two of them can renew it at the same moment.
        refreshTokenReuseInterval: 60,
        extensions: [
          {
            claims: {
              accessToken: ({ client, user }) => ({
                [SSO_CLAIM]: user && findConnection(database, client.clientId, user.id)?.user.ssoOrganizationId,
              }),
            },
          },
        ],
      }),
      // An agent on another computer shows a link, because the person could not reach a page there.
      oauthDeviceAuthorization({ verificationUri: `${url}${CONNECT_PATH}` }),
    ],
  });

export type Auth = ReturnType<typeof createAuth>;
