/** The address for agents in the dashboard. */
export const AGENT_PATH = "/mcp";

/** An agent sends an app as one text, so the whole text is in memory. */
export const AGENT_BYTES = 32 * 1024 * 1024;

/** What a person lets an agent do with their channels in the dashboard. The role of the person still limits it. */
export const READ = "channels:read";

export const WRITE = "channels:write";

/** With this one an agent stays connected after its first hour. */
export const STAY = "offline_access";

/** The code of a link, which the agent and the dashboard show in the same way so that the person can compare them. */
export const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

export const ONLY_LOOK = "The person lets this app only look at channels.";

/** Reads the address of a dashboard. A session or an app that goes there over plain HTTP could be stolen on the way. */
export const readAddress = (text: string, name: string) => {
  const url = URL.parse(text);
  const isLocal = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

  if (!url || (url.protocol !== "https:" && !isLocal)) {
    throw new Error(`${name} must start with https:// unless it is on localhost: ${text}`);
  }

  if (url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} must be an address without a path: ${text}`);
  }

  return url.origin;
};
