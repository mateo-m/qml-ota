import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";

export const CLIENT = { clientId: "quilm", clientSecret: "the secret of the provider" };

type Claims = { readonly [name: string]: unknown };

type Token = { issuer: string; audience: string | string[]; claims: Claims; seconds: number };

const keyPair = await generateKeyPair("RS256");

const otherKeyPair = await generateKeyPair("RS256");

const strangeKeyPair = await generateKeyPair("RS256");

const shortKeyPair = await generateKeyPair("Ed25519");

const publicKey = { ...(await exportJWK(keyPair.publicKey)), kid: "1", alg: "RS256", use: "sig" };

const shortPublicKey = { ...(await exportJWK(shortKeyPair.publicKey)), kid: "3", alg: "Ed25519", use: "sig" };

const otherPublicKey = { ...(await exportJWK(otherKeyPair.publicKey)), kid: "2", alg: "RS256", use: "sig" };

/** An identity provider like the one of a company. Every sign-in gives the person that the test names. */
export const createProvider = () => {
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string }>();
  const asked: { path: string; text: string; headers: Headers }[] = [];
  let person: Claims = {};
  let about: Record<string, unknown> = {};
  let changeToken = (token: Token): Token => token;
  let sign = async (payload: JWTPayload) =>
    new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid: "1" }).sign(keyPair.privateKey);
  let userInfo: () => object = () => person;
  let keys: readonly object[] = [publicKey, shortPublicKey];
  const broken = new Map<string, number>();
  const held = new Map<string, { arrive: () => void; wait: Promise<void> }>();

  const trade = async (form: URLSearchParams, login: string | null) => {
    const known = codes.get(form.get("code") ?? "");
    const verifier = new TextEncoder().encode(form.get("code_verifier") ?? "");
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", verifier)).toString("base64url");
    const [id, secret] = atob(login?.replace("Basic ", "") ?? "")
      .split(":")
      .map((part) => new URLSearchParams(`part=${part}`).get("part"));

    codes.delete(form.get("code") ?? "");
    if (id !== CLIENT.clientId || secret !== CLIENT.clientSecret) {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    if (!known || known.challenge !== challenge || known.redirect !== form.get("redirect_uri")) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }

    const { issuer, audience, claims, seconds } = changeToken({
      issuer: origin,
      audience: CLIENT.clientId,
      claims: { ...person, nonce: known.nonce },
      seconds: 300,
    });
    const now = Math.floor(Date.now() / 1000);

    return Response.json({
      access_token: "access",
      token_type: "Bearer",
      id_token: await sign({ ...claims, iss: issuer, aud: audience, iat: now, exp: now + seconds }),
    });
  };

  const authorize = (address: string) => {
    const { searchParams } = new URL(address);
    const redirect = new URL(searchParams.get("redirect_uri") ?? "");
    const code = crypto.randomUUID();

    codes.set(code, {
      nonce: searchParams.get("nonce") ?? "",
      challenge: searchParams.get("code_challenge") ?? "",
      redirect: redirect.href,
    });
    redirect.searchParams.set("code", code);
    redirect.searchParams.set("state", searchParams.get("state") ?? "");
    redirect.searchParams.set("iss", origin);

    return redirect;
  };

  const answer = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const text = await request.text();

    asked.push({ path: pathname, text, headers: request.headers });

    const stop = held.get(pathname);

    held.delete(pathname);
    stop?.arrive();
    await stop?.wait;

    const status = broken.get(pathname);

    if (status !== undefined) return new Response("Try again later", { status });
    switch (pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          jwks_uri: `${origin}/keys`,
          userinfo_endpoint: `${origin}/userinfo`,
          ...about,
        });
      case "/authorize":
        return Response.redirect(authorize(request.url).href, 302);
      case "/token":
        return trade(new URLSearchParams(text), request.headers.get("authorization"));
      case "/keys":
        return Response.json({ keys });
      case "/userinfo":
        return Response.json(userInfo());
      default:
        return new Response("Not found", { status: 404 });
    }
  };
  const server: Bun.Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: answer,
  });
  const origin: string = `http://localhost:${server.port}`;

  return {
    issuer: origin,
    asked,
    /** Signs the person in at the provider, and gives the address that the browser goes back to. */
    authorize,
    setPerson: (next: Claims) => {
      person = next;
    },
    /** Changes what the provider says about itself. */
    setAbout: (next: Record<string, unknown>) => {
      about = next;
    },
    setToken: (next: (token: Token) => Token) => {
      changeToken = next;
    },
    setUserInfo: (next: typeof userInfo) => {
      userInfo = next;
    },
    /** Answers this path only with the status from now on. */
    break: (path: string, status: number) => {
      broken.set(path, status);
    },
    /** Holds up the next answer of this path, until the test goes on. */
    hold: (path: string) => {
      const [arrival, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];

      held.set(path, { arrive: arrival.resolve, wait: release.promise });

      return { arrival: arrival.promise, release: release.resolve };
    },
    /** Publishes a second key, and gives none of them a name. */
    hideNames: () => {
      keys = [otherPublicKey, publicKey].map(({ kid: _, ...key }) => key);
      sign = async (payload) => new SignJWT(payload).setProtectedHeader({ alg: "RS256" }).sign(keyPair.privateKey);
    },
    /** Signs with a key that the provider never published, with the client secret, or not at all. */
    signWith: (kind: "other key" | "nameless key" | "other algorithm" | "client secret" | "nothing") => {
      sign = async (payload) => {
        const token = new SignJWT(payload);

        if (kind === "other key") {
          return token.setProtectedHeader({ alg: "RS256", kid: "1" }).sign(otherKeyPair.privateKey);
        }
        if (kind === "nameless key") {
          return token.setProtectedHeader({ alg: "RS256" }).sign(strangeKeyPair.privateKey);
        }
        if (kind === "other algorithm") {
          return token.setProtectedHeader({ alg: "Ed25519", kid: "3" }).sign(shortKeyPair.privateKey);
        }
        if (kind === "client secret") {
          return token.setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(CLIENT.clientSecret));
        }

        return `${[{ alg: "none" }, payload].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".")}.`;
      };
    },
    stop: () => server.stop(true),
  };
};

export type Provider = ReturnType<typeof createProvider>;
