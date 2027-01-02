import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MB, UPLOAD_MB } from "../shared/limits.ts";
import { findUserId, turnOffTwoSteps } from "./accounts.ts";
import { createApp } from "./app.ts";
import { openChannel } from "./channel.ts";
import { readAddress } from "../../src/access.js";
import { readChannels, readProxies } from "./config.ts";
import { type Database, openDatabase } from "./database.ts";
import { makeAdmin } from "./users.ts";

const {
  CHANNELS,
  DATA = "data",
  PORT = "3000",
  DASHBOARD_URL = `http://localhost:${PORT}`,
  TRUSTED_PROXIES,
} = process.env;

/** Signs the session cookies. */
const readSecret = (path: string) => {
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("base64url"), { mode: 0o600 });

  return readFileSync(path, "utf8");
};

const [command, email = ""] = process.argv.slice(2);

/** For a person who cannot get in, and for a server without an admin. */
const COMMANDS: Partial<Record<string, { run: (database: Database, userId: string) => void; done: string }>> = {
  "turn-off-two-steps": { run: turnOffTwoSteps, done: "can sign in with the password alone." },
  "make-admin": { run: makeAdmin, done: "is a server admin now." },
};

const runCommand = (name: string) => {
  const command = COMMANDS[name];

  if (!command) {
    const known = Object.keys(COMMANDS).map((name) => `${name} <email>`);

    throw new Error(`The dashboard does not know the command "${name}". It has these: ${known.join(", ")}`);
  }

  const database = openDatabase(join(DATA, "dashboard.sqlite"));
  const userId = findUserId(database, email);

  if (userId === undefined) throw new Error(`No account has the address "${email}".`);

  command.run(database, userId);
  console.info(`${email} ${command.done}`);
};

const startServer = () => {
  const configs = readChannels(CHANNELS);
  const url = readAddress(DASHBOARD_URL, "DASHBOARD_URL");
  const isProxy = readProxies(TRUSTED_PROXIES);

  mkdirSync(DATA, { recursive: true });

  const database = openDatabase(join(DATA, "dashboard.sqlite"));
  const dashboard = createApp({
    database,
    url,
    secret: readSecret(join(DATA, "secret")),
    channels: configs.map((config) => openChannel(config, database)),
    pages: join(import.meta.dir, "..", "dist"),
    isProxy,
  });
  const setupPath = dashboard.join.getSetupPath();

  // A change of a channel waits for its host, and Bun closes a connection without an answer after 10 seconds.
  dashboard.app.listen({
    port: Number(PORT),
    hostname: "0.0.0.0",
    idleTimeout: 255,
    // The form around the files takes some room too.
    maxRequestBodySize: (UPLOAD_MB + 1) * MB,
  });
  // The first process of a container ignores these signals unless it listens to them.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit());
  console.info(`The dashboard listens on port ${PORT}. Open it at ${url}`);
  if (setupPath) console.info(`Open this link to create the first account: ${url}${setupPath}`);
};

try {
  if (command === undefined) startServer();
  else runCommand(command);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
