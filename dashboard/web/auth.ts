import { passkeyClient } from "@better-auth/passkey/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/svelte";

import { Failure, NO_ANSWER } from "./api.ts";

export const auth = createAuthClient({
  plugins: [twoFactorClient(), passkeyClient()],
});

const WRONG_ADDRESS =
  "Passkeys do not work at this address. Ask the person who runs the server to put it in DASHBOARD_URL.";

/** The browser reports these itself, so the server does not know them. */
type BrowserCode =
  "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" | "ERROR_INVALID_DOMAIN" | "ERROR_INVALID_RP_ID" | "SESSION_NOT_FRESH";

/** The ones of OAuth, which an app and a person go through together. */
type AppCode = "invalid_signature";

const MESSAGES: Partial<Record<string, string>> = {
  INVALID_EMAIL_OR_PASSWORD: "The email address or the password is wrong.",
  INVALID_PASSWORD: "The current password is wrong.",
  INVALID_TOKEN: "This link does not work any more. Ask for a new one.",
  INVALID_CODE: "This code is wrong or too old. Enter the one that your app shows now.",
  INVALID_BACKUP_CODE: "This backup code is wrong, or you used it before.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many wrong codes. Go back and sign in again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Try again in 15 minutes.",
  INVALID_TWO_FACTOR_COOKIE: "This took too long. Go back and sign in again.",
  invalid_signature: "This took too long. Start again in the app.",
  CHALLENGE_NOT_FOUND: "This took too long. Try again.",
  PASSKEY_NOT_FOUND: "This passkey is not in this dashboard any more. Sign in with your password.",
  SESSION_NOT_FRESH: "You signed in more than a day ago. Sign out, sign in again, and then add the passkey.",
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: "This device already has a passkey for your account.",
  ERROR_INVALID_DOMAIN: WRONG_ADDRESS,
  ERROR_INVALID_RP_ID: WRONG_ADDRESS,
} satisfies Partial<Record<keyof typeof auth.$ERROR_CODES | BrowserCode | AppCode, string>>;

type Answer<Data> =
  | { readonly data: Data; readonly error: null }
  | {
      readonly data: null;
      readonly error: {
        readonly status: number;
        readonly code?: string | undefined;
        readonly message?: string | undefined;
        /** The code in an answer of OAuth. */
        readonly error?: string | undefined;
      };
    };

const readData = <Data>({ data, error }: Answer<Data>) => {
  if (error === null) return data;

  const message = MESSAGES[error.code ?? error.error ?? ""];

  if (error.status === 429 && !message)
    throw new Failure("Too many attempts. Wait a few minutes and try again.", error.status);

  throw new Failure(message ?? error.message ?? NO_ANSWER, error.status);
};

const reach = <Data>(request: Promise<Answer<Data>>) =>
  request.catch(() => {
    throw new Failure(NO_ANSWER);
  });

export const readAuthAnswer = async <Data>(request: Promise<Answer<Data>>) => readData(await reach(request));

const CANCELS = new Set(["AUTH_CANCELLED", "ERROR_CEREMONY_ABORTED", "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY"]);

/** `null` when the person closed the window of the browser. That is not an error. */
export const readPasskeyAnswer = async <Data>(request: Promise<Answer<Data>>) => {
  const answer = await reach(request);

  return CANCELS.has(answer.error?.code ?? "") ? null : readData(answer);
};

/** A browser has passkeys only on HTTPS and on localhost. */
export const hasPasskeys = "PublicKeyCredential" in window;
