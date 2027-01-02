import { requireMcpAuth } from "@better-auth/mcp";

import { AGENT_BYTES, AGENT_PATH, ONLY_LOOK, READ, STAY, WRITE } from "../../src/access.js";
import { type AgentHost, type AgentTarget, answerAgent } from "../../src/mcp.js";
import { Problem } from "../../src/problem.js";
import { version } from "../../package.json" with { type: "json" };
import type { Ability, Role } from "../shared/permissions.ts";
import { findConnection } from "./apps.ts";
import { type Auth, DISCOVERY_PATHS } from "./auth.ts";
import type { Channel, DeviceTarget } from "./channel.ts";
import type { Database } from "./database.ts";
import type { Actor } from "./log.ts";
import type { Visitor } from "./visitor.ts";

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
  readonly listOthers: (channel: Channel) => readonly { readonly address: string }[];
  readonly findTarget: (channel: Channel, target: AgentTarget) => DeviceTarget;
};

/** Answers the AI agents. Each one has the rights of the person who connected it, or only the right to look. */
export const createAgent = ({ auth, database, url, listChannels, listOthers, findChannel, findTarget }: Options) => {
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

    const openConnected = () => {
      const opened = open();

      if (!opened) throw new Problem(401, "The person disconnected this app from the dashboard.");

      return opened;
    };

    const openChannel = (name: string, ability?: Ability) => {
      const opened = openConnected();

      if (ability && !opened.canChange) throw new Problem(403, ONLY_LOOK);

      return findChannel(opened.account, name, ability);
    };

    const opened = open();

    if (!opened) return null;

    const host: AgentHost = {
      version,
      canChange: opened.canChange,
      uploads: "files",
      list: () =>
        listChannels(openConnected().account.user).flatMap(({ name: organization, role, channels }) =>
          channels.map(({ name, id }) => ({ name, id, organization, abilities: role.abilities })),
        ),
      open: (name) => ({
        read: async () => {
          const { days: _, ...details } = await openChannel(name).channel.read();

          return details;
        },
        explain: async (device) => {
          const { channel } = openChannel(name);

          return channel.explain(device, listOthers(channel));
        },
        makeLive: (revision, share) => {
          const open = () => openChannel(name, "make-live");
          const { channel, actor } = open();

          return channel.makeLive(revision, share, actor, async () => open());
        },
        stopRollout: () => {
          const open = () => openChannel(name, "make-live");
          const { channel, actor } = open();

          return channel.stopRollout(actor, async () => open());
        },
        assignDevice: (code, target) => {
          const open = () => openChannel(name, "make-live");
          const { channel, actor } = open();

          return channel.assignDevice(code, { target: findTarget(channel, target) }, actor, async () => open());
        },
        removeDevice: (code) => {
          const open = () => openChannel(name, "make-live");
          const { channel, actor } = open();

          return channel.removeDevice(code, actor, async () => open());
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

        return answerAgent(host, request, AGENT_BYTES);
      },
      { resource: address, requiredScopes: [READ], challengeScopes: [READ, WRITE, STAY] },
    );

    // Behind a proxy the request has another address than the one that the app used.
    return answer(new Request(address, request));
  };
};
