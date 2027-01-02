import { statSync } from "node:fs";
import { isAbsolute } from "node:path";

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

import type { ChannelConfig } from "./config.js";
import { type Release, manageChannel } from "./manage.js";
import { Problem } from "./problem.js";
import type { StoredFile } from "./storage.js";

/** What an agent can do with one channel. Each one throws a `Problem` that the agent can read. */
export type AgentChannel = {
  readonly read: () => Promise<object>;
  readonly makeLive: (revision: string) => Promise<Release>;
  readonly turnOff: () => Promise<void>;
  readonly upload: (version: string, source: string | readonly StoredFile[]) => Promise<object>;
};

/** Where the channels come from: the computer of a person, or the dashboard with the rights of one person. */
export type AgentHost = {
  /** The version of qml-ota. */
  readonly version: string;
  /** Without the rights to change something, the agent does not get the tools for it. */
  readonly canChange: boolean;
  /** Only an agent on the same computer can give a folder. */
  readonly uploads: "folder" | "files";
  readonly list: () => readonly object[] | Promise<readonly object[]>;
  readonly open: (name: string) => AgentChannel | Promise<AgentChannel>;
  /** What the agent gets to read about an error that is not a `Problem`. */
  readonly explain: (error: unknown) => string;
};

const INSTRUCTIONS = `qml-ota sends updates to apps that are written in QML.
Each app has a channel. A channel has versions, and at most one of them is live. Devices open the live one.
To send an update, upload a version and then make it live. An upload alone changes nothing on the devices.
To go back, make an older version live again.`;

const channel = z.string().describe("The name of the channel, from list_channels.");

const version = z.string().describe("Three numbers, for example 1.0.1. Use a higher one than the newest version.");

const SOURCES = {
  folder: {
    schema: z.object({
      channel,
      version,
      folder: z.string().describe("The absolute path of the folder with the built app. Root.qml is usually in it."),
    }),
    note: "It takes all files of the folder, except those whose path has a name that starts with a dot.",
  },
  files: {
    schema: z.object({
      channel,
      version,
      files: z
        .array(
          z.object({
            path: z.string().describe("The path in the app with forward slashes, for example parts/Hand.qml."),
            content: z.string(),
            encoding: z
              .enum(["utf8", "base64"])
              .default("utf8")
              .describe("Use base64 for images and other binary files."),
          }),
        )
        .min(1)
        .describe("All files of the app, also those that did not change."),
    }),
    note: "For a large app, use the page of the dashboard or the command qml-ota mcp on the computer that has the files.",
  },
} as const;

const DANGER =
  "It changes what every device with this app opens at its next start. Unless the person asked for exactly this change, ask them first.";

const readFolder = (folder: string) => {
  if (!isAbsolute(folder)) throw new Problem(422, `Give the absolute path of the folder: ${folder}`);
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new Problem(404, `There is no folder ${folder}`);

  return folder;
};

const createAgentServer = (host: AgentHost) => {
  const server = new McpServer(
    { name: "qml-ota", version: host.version },
    { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } },
  );

  const answer = async (run: () => unknown) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
    } catch (error) {
      const lines = error instanceof Problem ? [error.message, ...error.details] : [host.explain(error)];

      return { content: [{ type: "text" as const, text: lines.join("\n") }], isError: true };
    }
  };

  server.registerTool(
    "list_channels",
    {
      title: "List the channels",
      description: "Lists the channels that you can see, with the id of the app of each one.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => answer(() => host.list()),
  );

  server.registerTool(
    "read_channel",
    {
      title: "Look at a channel",
      description: `Shows one channel: the live version, whether its host already sends it, and all versions with their revisions.
"served" compares the host with the live version. "behind" means that devices still get another version.`,
      inputSchema: z.object({ channel }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ channel }) => answer(async () => (await host.open(channel)).read()),
  );

  if (!host.canChange) return server;

  const addUpload = <Input extends { channel: string; version: string }>(
    { schema, note }: { readonly schema: z.ZodType<Input>; readonly note: string },
    readSource: (input: Input) => string | readonly StoredFile[],
  ) =>
    server.registerTool(
      "upload_version",
      {
        title: "Upload a version",
        description: `Adds a new version to a channel. Devices do not get it before someone uses make_live. ${note}`,
        inputSchema: schema,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      (input: Input) => answer(async () => (await host.open(input.channel)).upload(input.version, readSource(input))),
    );

  if (host.uploads === "folder") addUpload(SOURCES.folder, ({ folder }) => readFolder(folder));
  else {
    addUpload(SOURCES.files, ({ files }) =>
      files.map(({ path, content, encoding }) => ({ path, bytes: Buffer.from(content, encoding) })),
    );
  }

  server.registerTool(
    "make_live",
    {
      title: "Make a version live",
      description: `Sends one version to the devices. ${DANGER} It first downloads the whole version from the host, and changes nothing when a file is missing there. That can take two minutes.`,
      inputSchema: z.object({
        channel,
        revision: z.string().describe("The revision of the version, from read_channel or upload_version."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ channel, revision }) => answer(async () => (await host.open(channel)).makeLive(revision)),
  );

  server.registerTool(
    "turn_off_updates",
    {
      title: "Turn updates off",
      description: `Takes the live version away, so devices open the version that came with the installed app. ${DANGER} The versions stay, so make_live turns updates on again.`,
      inputSchema: z.object({ channel }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    ({ channel }) =>
      answer(async () => {
        await (await host.open(channel)).turnOff();

        return { live: null };
      }),
  );

  return server;
};

type Local = {
  readonly version: string;
  readonly channels: readonly ChannelConfig[];
  /** The texts of the private keys that sign each upload. */
  readonly privateKeys: readonly string[];
  readonly isReadOnly: boolean;
};

/** Serves an agent that started this process and talks to it over the standard input and output. */
export const serveAgent = (host: AgentHost) => serveStdio(() => createAgentServer(host));

export const serveLocalAgent = ({ version, channels, privateKeys, isReadOnly }: Local) => {
  const opened = new Map(channels.map((config) => [config.name, manageChannel(config)]));
  const host: AgentHost = {
    version,
    canChange: !isReadOnly,
    uploads: "folder",
    list: () => channels.map(({ name, id, address }) => ({ name, id, address })),
    open: (name) => {
      const channel = opened.get(name);

      if (!channel) throw new Problem(404, `There is no channel ${name}. Use list_channels to find its name.`);

      return {
        read: async () => {
          const { seen: _, ...details } = await channel.read(() => null);

          return details;
        },
        makeLive: channel.makeLive,
        turnOff: channel.turnOff,
        upload: (version, source) => channel.upload({ version, source, privateKeys }),
      };
    },
    explain: (error) => (error instanceof Error ? error.message : String(error)),
  };

  serveAgent(host);
};

/** Answers one request of an agent over HTTP. The caller checks first who it is. */
export const answerAgent = (host: AgentHost, request: Request, maxRequestBodySize: number) =>
  createMcpHandler(() => createAgentServer(host), {
    maxRequestBodySize,
    // A change can wait for minutes, and a stream keeps the proxies on the way from closing the connection.
    responseMode: "sse",
    // Nothing here sends a change to an agent on its own.
    maxSubscriptions: 0,
  }).fetch(request);
