import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Client, ProtocolError, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";

import { AGENT_BYTES, AGENT_PATH, ONLY_LOOK } from "./access.js";
import { createConnection } from "./connection.js";
import { type AgentHost, serveAgent } from "./mcp.js";
import { Problem } from "./problem.js";
import { listFiles } from "./publish.js";
import { hasPrivateKey } from "./secret.js";
import type { StoredFile } from "./storage.js";

/** A change waits for the changes before it, and for the check of a whole version. */
const CALL_MS = 10 * 60_000;

/** Some agents stop a tool after one minute. */
const CONNECT_MS = 45_000;

const OLD_DASHBOARD =
  "This dashboard is older than the quilm command and does not have this tool. Ask the person to update the dashboard.";

type Options = {
  readonly version: string;
  /** The origin of the dashboard. */
  readonly address: string;
  readonly isReadOnly: boolean;
};

const readFolder = (folder: string): readonly StoredFile[] =>
  listFiles(folder).map((path) => ({ path, bytes: readFileSync(join(folder, path)) }));

/** Serves the channels of a dashboard to an agent on this computer. The dashboard does the work of each tool. */
export const serveRemoteAgent = ({ version, address, isReadOnly }: Options) => {
  const connection = createConnection(address, isReadOnly);

  const call = async <Answer>(
    name: string,
    values: Record<string, unknown> = {},
    isChange = false,
    end = Date.now() + CONNECT_MS,
  ): Promise<Answer> => {
    const { access, canChange } = await connection.open(end);

    if (isChange && !canChange) throw new Problem(403, ONLY_LOOK);

    const client = new Client({ name: "quilm", version });

    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(AGENT_PATH, address), {
          authProvider: { token: () => Promise.resolve(access) },
        }),
      );

      const { content, isError } = await client.callTool({ name, arguments: values }, { timeout: CALL_MS });
      const text = content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

      if (isError) throw new Problem(422, text);

      return JSON.parse(text) as Answer;
    } catch (error) {
      // The protocol has no code of its own for a tool that is not there.
      if (error instanceof ProtocolError && error.message.includes(`Tool ${name} not found`)) {
        throw new Problem(404, OLD_DASHBOARD);
      }
      if (!(error instanceof UnauthorizedError)) throw error;
      await connection.forget(end, access);
    } finally {
      await client.close();
    }

    // Without the old access, this asks the person again.
    return call(name, values, isChange, end);
  };

  const host: AgentHost = {
    version,
    canChange: !isReadOnly,
    uploads: "folder",
    list: () => call("list_channels"),
    open: (channel) => ({
      read: () => call("read_channel", { channel }),
      explain: ({ publicKeys, ...device }) => call("explain_update", { channel, ...device, public_keys: publicKeys }),
      makeLive: (revision, share) =>
        share === 100
          ? call("make_live", { channel, revision }, true)
          : call("set_rollout", { channel, revision, share }, true),
      stopRollout: () => call("stop_rollout", { channel }, true),
      assignDevice: (code, target) =>
        call(
          "set_test_device",
          { channel, code, ...("channel" in target ? { other_channel: target.channel } : target) },
          true,
        ),
      removeDevice: (code) => call("remove_test_device", { channel, code }, true),
      turnOff: () => call("turn_off_updates", { channel }, true),
      upload: (version, source) => {
        const found = typeof source === "string" ? readFolder(source) : source;
        const secret = found.find(({ bytes }) => hasPrivateKey(bytes));

        if (secret) {
          throw new Problem(
            422,
            `${secret.path} has a private key. Nothing was uploaded. Take it out of the folder first.`,
          );
        }

        const files = found.map(({ path, bytes }) => ({
          path,
          content: Buffer.from(bytes).toString("base64"),
          encoding: "base64",
        }));

        // The rest is for the other parts of the request.
        if (JSON.stringify(files).length > AGENT_BYTES - 4096) {
          throw new Problem(
            413,
            "These files are too large for an agent. Ask the person to upload them in the dashboard.",
          );
        }

        return call("upload_version", { channel, version, files }, true);
      },
    }),
    explain: (error) => {
      if (!(error instanceof Error)) return String(error);

      return `There is no connection to ${address}: ${error.message}`;
    },
  };

  serveAgent(host);
};
