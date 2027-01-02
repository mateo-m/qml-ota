import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { AGENT_PATH, READ, STAY, WRITE, formatCode } from "./access.js";
import { Problem } from "./problem.js";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

type Link = {
  readonly secret: string;
  readonly code: string;
  readonly address: string;
  readonly expires: number;
  readonly seconds: number;
};

type Tokens = {
  readonly access: string;
  readonly refresh?: string | undefined;
  readonly expires: number;
  readonly canChange: boolean;
};

/** What this computer keeps about one dashboard. */
type Saved = {
  readonly clientId: string;
  /** The link that the person did not answer yet. */
  readonly link?: Link;
  readonly tokens?: Tokens;
};

type Endpoints = {
  readonly registration_endpoint: string;
  readonly token_endpoint: string;
  readonly device_authorization_endpoint: string;
};

type Refusal = { readonly error: string; readonly error_description?: string };

type TokenAnswer = {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly expires_in: number;
  readonly scope: string;
};

type LinkAnswer = {
  readonly device_code: string;
  readonly user_code: string;
  readonly verification_uri_complete: string;
  readonly expires_in: number;
  readonly interval: number;
};

const isRefusal = (answer: object): answer is Refusal => "error" in answer;

const checkAnswer = <Answer extends object>(answer: Answer | Refusal) => {
  if (isRefusal(answer)) {
    throw new Problem(502, `The dashboard refused the connection: ${answer.error_description ?? answer.error}`);
  }

  return answer;
};

/** What this computer keeps about one dashboard, for all agents on it. */
const openFile = (address: string, isReadOnly: boolean) => {
  const folder = join(homedir(), ".quilm");
  // A server on the same host can have another scheme or port, and must not get this access.
  const name = encodeURIComponent(new URL(address).origin);
  const path = join(folder, `${isReadOnly ? "read-only-" : ""}${name}.json`);

  return {
    read: () => {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Saved;
      } catch {
        return null;
      }
    },
    write: (saved: Saved) => writeFileSync(path, JSON.stringify(saved), { mode: 0o600 }),
    /** Each agent is a process of its own. The system opens a lock of SQLite again when its process stops. */
    hold: async <Result>(end: number, work: () => Result | Promise<Result>) => {
      mkdirSync(folder, { recursive: true, mode: 0o700 });

      using lock = new Database(`${path}.lock`);

      for (;;) {
        try {
          lock.run("BEGIN EXCLUSIVE");
          break;
        } catch (error) {
          if (!(error instanceof SQLiteError && error.code === "SQLITE_BUSY")) throw error;
          if (Date.now() > end)
            throw new Problem(409, "Another agent on this computer connects to it now. Try again in a minute.");

          // SQLite does not tell when a lock is free, and its own wait stops the whole process.
          await Bun.sleep(50);
        }
      }

      return await work();
    },
  };
};

const describeLink = ({ address, code }: Link) =>
  new Problem(401, "This computer is not connected to the dashboard yet.", [
    `Show this link to the person, and ask them to open it on any of their devices: ${address}`,
    `The page has to show the code ${formatCode(code)}.`,
    "After they connected it, use this tool again.",
  ]);

/**
 * The access of this computer to a dashboard. A person gives it on any device, because this one may have no screen.
 * Each `end` is the time when the agent needs an answer, also when another agent or the dashboard is slow.
 */
export const createConnection = (address: string, isReadOnly: boolean) => {
  const file = openFile(address, isReadOnly);
  const resource = `${address}${AGENT_PATH}`;

  /** The code that this agent gave to the person. */
  let shown = "";

  const ask = async <Answer extends object>(
    end: number,
    url: string,
    init?: RequestInit,
  ): Promise<Answer | Refusal> => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(Math.max(0, end - Date.now())) });
    const answer = (await response.json().catch(() => null)) as Answer | Refusal | null;

    if (answer && (response.ok || (response.status < 500 && isRefusal(answer)))) return answer;
    if (response.status === 429) throw new Problem(429, "The dashboard got too many requests. Try again in a minute.");

    throw new Problem(502, `There is no dashboard for agents at ${address} (${response.status})`);
  };

  const sendForm = <Answer extends object>(end: number, url: string, values: Record<string, string>) =>
    ask<Answer>(end, url, { method: "POST", body: new URLSearchParams({ ...values, resource }) });

  const register = async (end: number, { registration_endpoint }: Endpoints) => {
    const answer = await ask<{ client_id: string }>(end, registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: `Quilm on ${hostname().replace(/\.local$/, "")}`,
        grant_types: [DEVICE_GRANT, "refresh_token"],
        response_types: [],
        token_endpoint_auth_method: "none",
      }),
    });

    return checkAnswer(answer).client_id;
  };

  const createLink = async (end: number, endpoints: Endpoints, known?: string): Promise<never> => {
    const clientId = known ?? (await register(end, endpoints));
    const answer = await sendForm<LinkAnswer>(end, endpoints.device_authorization_endpoint, {
      client_id: clientId,
      scope: (isReadOnly ? [READ, STAY] : [READ, WRITE, STAY]).join(" "),
    });

    // The dashboard removes the apps that nobody connected.
    if (known && isRefusal(answer) && answer.error === "invalid_client") return createLink(end, endpoints);

    const { device_code, user_code, verification_uri_complete, expires_in, interval } = checkAnswer(answer);
    const link: Link = {
      secret: device_code,
      code: user_code,
      address: verification_uri_complete,
      expires: Date.now() + expires_in * 1000,
      seconds: interval,
    };

    file.write({ clientId, link });
    shown = link.code;

    throw describeLink(link);
  };

  const keep = (clientId: string, { access_token, refresh_token, expires_in, scope }: TokenAnswer) => {
    const tokens: Tokens = {
      access: access_token,
      refresh: refresh_token,
      // One minute earlier, so that it does not end on the way.
      expires: Date.now() + (expires_in - 60) * 1000,
      canChange: scope.split(" ").includes(WRITE),
    };

    file.write({ clientId, tokens });

    return tokens;
  };

  /** Gives the link when the person did not answer it yet. */
  const connect = async (end: number): Promise<Tokens | Link> => {
    const saved = file.read();

    if (saved?.tokens && saved.tokens.expires > Date.now()) return saved.tokens;

    const endpoints = checkAnswer(
      await ask<Endpoints>(end, `${address}/.well-known/oauth-authorization-server/api/auth`),
    );

    if (!saved) return createLink(end, endpoints);

    const { clientId, link, tokens } = saved;

    if (tokens?.refresh) {
      const answer = await sendForm<TokenAnswer>(end, endpoints.token_endpoint, {
        grant_type: "refresh_token",
        refresh_token: tokens.refresh,
        client_id: clientId,
      });

      if (!isRefusal(answer)) return keep(clientId, answer);
    }

    if (link && link.expires > Date.now()) {
      const answer = await sendForm<TokenAnswer>(end, endpoints.token_endpoint, {
        grant_type: DEVICE_GRANT,
        device_code: link.secret,
        client_id: clientId,
      });

      if (!isRefusal(answer)) return keep(clientId, answer);
      if (answer.error === "authorization_pending") return link;

      // Another agent asked for the same link a moment ago. From now on, all of them have to wait longer.
      if (answer.error === "slow_down") {
        const slower = { ...link, seconds: link.seconds + 5 };

        file.write({ clientId, link: slower });

        return slower;
      }

      if (answer.error === "access_denied") {
        file.write({ clientId });

        throw new Problem(403, "The person did not connect this computer. Ask them before you try again.");
      }
    }

    return createLink(end, endpoints, clientId);
  };

  /** The dashboard cannot send the answer of the person, so the standard for such links (RFC 8628) is to ask for it. */
  const waitForPerson = async (end: number) => {
    for (;;) {
      const result = await file.hold(end, () => connect(end));

      if ("access" in result) return result;

      const isNew = shown !== result.code;

      shown = result.code;

      if (isNew || Date.now() + result.seconds * 1000 > end) throw describeLink(result);

      await Bun.sleep(result.seconds * 1000);
    }
  };

  let connecting: Promise<Tokens> | undefined;

  return {
    /** Throws a `Problem` with a link for the person when nobody connected this computer yet. */
    open: (end: number) =>
      (connecting ??= waitForPerson(end).finally(() => {
        connecting = undefined;
      })),
    /** The dashboard did not take this access any more, because the person disconnected this computer. */
    forget: (end: number, access: string) =>
      file.hold(end, () => {
        const saved = file.read();

        if (saved?.tokens?.access === access) file.write({ clientId: saved.clientId });
      }),
  };
};
