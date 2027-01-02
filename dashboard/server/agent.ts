import { requireMcpAuth } from "@better-auth/mcp";

import { type AgentHost, answerAgent } from "../../src/mcp.js";
import { Problem } from "../../src/problem.js";
import { version } from "../../package.json" with { type: "json" };
import { MB } from "../shared/limits.ts";
import type { Ability, Role } from "../shared/permissions.ts";
import { READ, STAY, WRITE } from "../shared/scopes.ts";
import { findConnection } from "./apps.ts";
import { AGENT_PATH, type Auth, DISCOVERY_PATHS } from "./auth.ts";
import type { Channel } from "./channel.ts";
import type { Database } from "./database.ts";
import type { Actor } from "./log.ts";
import type { Visitor } from "./visitor.ts";

/** An agent sends an app as one text, so the whole text is in memory. */
const MOST_BYTES = 32 * MB;

type User = { readonly id: string; readonly isAdmin: boolean };

type Options = {
  readonly auth: Auth;
  readonly database: Database;
  readonly url: string;
  readonly listChannels: (user: User) => readonly {
    readonly name: string;
    readonly role: Role;
    readonly channels: readonly { readonly name: string; readonly id: string }[];
  }[];
  readonly findChannel: (
    account: { readonly user: User; readonly actor: Actor },
    name: string,
    ability?: Ability,
  ) => { readonly channel: Channel; readonly actor: Actor; readonly role: Role };
};

/** Answers the AI agents. Each one has the rights of the person who connected it, or only the right to look. */
export const createAgent = ({ auth, database, url, listChannels, findChannel }: Options) => {
  const address = `${url}${AGENT_PATH}`;

  const createHost = (clientId: string, userId: string, granted: readonly string[], visitor: Visitor) => {
    /** The person can lose their rights or disconnect the app while a change waits, so each step asks again. */
    const open = () => {
      const connection = findConnection(database, clientId, userId);

      if (!connection) return null;

      const { user, person, email, app, scopes } = connection;

      return {
        account: { user, actor: { person, email, app, ...visitor } },
        canChange: [granted, scopes].every((scopes) => scopes.includes(WRITE)),
      };
    };

    const openChannel = (name: string, ability?: Ability) => {
      const opened = open();

      if (!opened) throw new Problem(401, "The person disconnected this app from the dashboard.");
      if (ability && !opened.canChange) throw new Problem(403, "The person lets this app only look at channels.");

      return findChannel(opened.account, name, ability);
    };

    const opened = open();

    if (!opened) return null;

    const host: AgentHost = {
      version,
      canChange: opened.canChange,
      uploads: "files",
      list: () =>
        listChannels(opened.account.user).flatMap(({ name: organization, role, channels }) =>
          channels.map(({ name, id }) => ({ name, id, organization, abilities: role.abilities })),
        ),
      open: (name) => ({
        read: async () => {
          const { days: _, ...details } = await openChannel(name).channel.read();

          return details;
        },
        makeLive: (revision) => {
          const open = () => openChannel(name, "make-live");
          const { channel, actor } = open();

          return channel.makeLive(revision, actor, async () => open());
        },
        turnOff: () => {
          const open = () => openChannel(name, "turn-off");
          const { channel, actor } = open();

          return channel.turnOff(actor, async () => open());
        },
        upload: (version, source) => {
          const open = () => openChannel(name, "upload");
          const { channel, actor } = open();

          if (typeof source === "string") throw new Problem(422, "Send the files of the app.");

          return channel.upload(version, source, actor, async () => open());
        },
      }),
      explain: (error) => {
        console.error(error);

        return "The dashboard could not do this. The log of the server says why.";
      },
    };

    return host;
  };

  return (request: Request, visitor: Visitor) => {
    const answer = requireMcpAuth(
      auth,
      (request, { sub = "", azp, scope }) => {
        const host = createHost(String(azp), sub, String(scope).split(" "), visitor);

        // The app asks the person again after this answer.
        if (!host) {
          const metadata = `resource_metadata="${url}${DISCOVERY_PATHS[0]}"`;

          return new Response(null, {
            status: 401,
            headers: { "WWW-Authenticate": `Bearer error="invalid_token", ${metadata}` },
          });
        }

        return answerAgent(host, request, MOST_BYTES);
      },
      { resource: address, requiredScopes: [READ], challengeScopes: [READ, WRITE, STAY] },
    );

    // Behind a proxy the request has another address than the one that the app used.
    return answer(new Request(address, request));
  };
};
