import { createLocalJWKSet, errors, type JSONWebKeySet, jwtVerify, type JWTVerifyOptions } from "jose";

import { Problem } from "../../src/problem.js";
import type { Outside } from "./outside.ts";

// A sign-in over OpenID Connect, with the code flow and PKCE: https://openid.net/specs/openid-connect-core-1_0.html

const MOST_BYTES = 256 * 1024;

const SCOPES = "openid email profile";

/** The ones with a public key. With a shared key, everyone who knows the client secret could sign. */
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

const GOOGLE = "https://accounts.google.com";

/** One tenant of Microsoft Entra ID, in the worldwide cloud or a national one. */
const ENTRA =
  /^https:\/\/login\.(microsoftonline\.com|microsoftonline\.us|partner\.microsoftonline\.cn)\/([\da-f-]{36})\/v2\.0$/;

/** The tenant that all personal accounts share, where everyone enters their own address. */
const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

const CLOCK_SECONDS = 60;

export type Client = { readonly issuer: string; readonly clientId: string; readonly clientSecret: string };

/** What one sign-in has to bring back. */
export type Attempt = { readonly state: string; readonly nonce: string; readonly verifier: string };

type Provider = {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly keysUrl: string;
  readonly personUrl: string | null;
  readonly takesSecretInBody: boolean;
};

type Json = Readonly<Record<string, unknown>>;

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

const createRandom = () => encode(crypto.getRandomValues(new Uint8Array(32)));

export const createAttempt = (): Attempt => ({
  state: createRandom(),
  nonce: createRandom(),
  verifier: createRandom(),
});

const readText = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

const readObject = (text: string): Json | null => {
  try {
    const value: unknown = JSON.parse(text);

    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
};

const ask = async (outside: Outside, address: string, message: Partial<Parameters<Outside["send"]>[1]> = {}) => {
  const { status, text } = await outside.send(address, { method: "GET", mostBytes: MOST_BYTES, ...message });

  return { status, body: readObject(text) };
};

/** Reads what the provider says about itself. */
export const discover = async (outside: Outside, issuer: string): Promise<Provider> => {
  const address = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const { status, body } = await ask(outside, address);

  if (status !== 200 || !body) {
    throw new Problem(422, `There is no identity provider at this issuer. ${address} answered with ${status}.`);
  }
  if (body["issuer"] !== issuer) {
    const named = readText(body["issuer"]);

    throw new Problem(422, `The provider gives another issuer. Use ${named ?? "the one from its settings"}.`);
  }

  const readAddress = (name: string) => {
    const address = readText(body[name]);

    return address && outside.checkAddress(address).href;
  };
  const authorizationUrl = readAddress("authorization_endpoint");
  const tokenUrl = readAddress("token_endpoint");
  const keysUrl = readAddress("jwks_uri");
  const methods = body["token_endpoint_auth_methods_supported"];

  if (!authorizationUrl || !tokenUrl || !keysUrl) {
    throw new Problem(422, "This provider does not support OpenID Connect sign-in.");
  }

  return {
    authorizationUrl,
    tokenUrl,
    keysUrl,
    personUrl: readAddress("userinfo_endpoint"),
    takesSecretInBody:
      Array.isArray(methods) && methods.includes("client_secret_post") && !methods.includes("client_secret_basic"),
  };
};

export const createSignInAddress = async (
  { authorizationUrl }: Provider,
  clientId: string,
  { state, nonce, verifier }: Attempt,
  redirect: string,
  /** Who signs in, when that is known. */
  email: string | null,
) => {
  const address = new URL(authorizationUrl);
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));

  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    nonce,
    code_challenge: encode(new Uint8Array(challenge)),
    code_challenge_method: "S256",
    ...(email !== null && { login_hint: email }),
  })) {
    address.searchParams.set(name, value);
  }

  return address.href;
};

/** The provider knows the reason, so the owner of the organization can look there. */
export class ProviderRefusal extends Error {}

/** A provider can leave out the names of its keys, and then any of them can be the right one. */
const verify = async (token: string, keys: JSONWebKeySet, checks: JWTVerifyOptions) => {
  try {
    return await jwtVerify(token, createLocalJWKSet(keys), checks);
  } catch (error) {
    if (!(error instanceof errors.JWKSMultipleMatchingKeys)) throw error;

    for await (const key of error) {
      try {
        return await jwtVerify(token, key, checks);
      } catch (wrong) {
        if (!(wrong instanceof errors.JWSSignatureVerificationFailed)) throw wrong;
      }
    }

    throw new errors.JWSSignatureVerificationFailed();
  }
};

/** Entra ID never says whether an address is verified, but there the admins of the tenant set it. */
export const setsAddresses = (issuer: string) => {
  const tenant = ENTRA.exec(issuer)?.[2];

  return tenant !== undefined && tenant !== PERSONAL_TENANT;
};

/** OAuth encodes both parts of the login as a form does, so a space is a plus. */
const encodeForm = (text: string) => new URLSearchParams([["", text]]).toString().slice(1);

/** Trades the code for the signed statement of the provider about the person, and checks it. */
export const readPerson = async (
  outside: Outside,
  { tokenUrl, keysUrl, personUrl, takesSecretInBody }: Provider,
  { issuer, clientId, clientSecret }: Client,
  { nonce, verifier }: Attempt,
  redirect: string,
  code: string,
) => {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    ...(takesSecretInBody && { client_id: clientId, client_secret: clientSecret }),
  });
  const login = [clientId, clientSecret].map(encodeForm).join(":");
  const answer = await ask(outside, tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      ...(!takesSecretInBody && { Authorization: `Basic ${Buffer.from(login).toString("base64")}` }),
    },
    body: form.toString(),
  });
  const token = readText(answer.body?.["id_token"]);

  // The settings are fine, and the same sign-in can work in a minute.
  if (answer.status === 429 || answer.status >= 500) throw new Error(`${tokenUrl} answered with ${answer.status}.`);
  if (answer.status !== 200 || !token) {
    throw new ProviderRefusal(`${tokenUrl} answered with ${answer.status}: ${readText(answer.body?.["error"])}`);
  }

  const keys = (await ask(outside, keysUrl)).body;

  if (!Array.isArray(keys?.["keys"])) throw new Error(`There are no keys at ${keysUrl}.`);

  const { payload } = await verify(token, keys as unknown as JSONWebKeySet, {
    issuer,
    audience: clientId,
    algorithms: ALGORITHMS,
    requiredClaims: ["sub", "iat", "exp"],
    clockTolerance: CLOCK_SECONDS,
  });
  const isForOther = payload["azp"] !== undefined && payload["azp"] !== clientId;

  if (payload["nonce"] !== nonce) throw new Error("The ID token belongs to another sign-in.");
  if (isForOther || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload["azp"] === undefined)) {
    throw new Error("The ID token belongs to another app.");
  }

  const subject = readText(payload.sub);

  if (!subject) throw new Error("The ID token names nobody.");

  let claims: Json = payload;

  // Some providers leave the address out of the token, and give it only here.
  if (!readText(claims["email"]) && personUrl) {
    const { body } = await ask(outside, personUrl, {
      headers: { Authorization: `Bearer ${readText(answer.body?.["access_token"])}` },
    });

    if (body?.["sub"] !== subject) throw new Error("The provider answered about another person.");
    claims = body;
  }

  const said = [payload, claims].map((part: Json) => part["email_verified"]).filter((value) => value !== undefined);

  return {
    subject,
    email: readText(claims["email"])?.toLowerCase() ?? null,
    name: readText(claims["name"]),
    // Google verifies an address too when it is outside of the organization, for example the one that a person had at a
    // company before: https://developers.google.com/identity/openid-connect/openid-connect#an-id-tokens-payload
    isVerified:
      (said.length > 0 || setsAddresses(issuer)) &&
      said.every((value) => value === true || value === "true") &&
      (issuer !== GOOGLE || readText(payload["hd"]) !== null),
  };
};
