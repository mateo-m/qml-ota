import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { publishUpdate } from "../../src/publish.js";
import type { Storage } from "../../src/storage.js";
import { createApp } from "../server/app.ts";
import { type ChannelDetails, openChannel } from "../server/channel.ts";
import type { ChannelConfig } from "../server/config.ts";
import { type Database, openDatabase } from "../server/database.ts";
import { createOutside, type Names } from "../server/outside.ts";
import { createVault } from "../server/vault.ts";
import { createWebhooks } from "../server/webhooks.ts";
import { PICTURE_SIZE } from "../shared/limits.ts";

export const ID = "org.example.clock";

const URL_OF_DASHBOARD = "https://dashboard.example.org";

export const ORIGIN = { Origin: URL_OF_DASHBOARD };

export const ACCOUNT = { name: "octocat", email: "octocat@example.com", password: "correct horse battery" };

export const createFiles = (title: string) => ({
  "Root.qml": `import QtQuick 2.15\nimport "parts"\nFocusScope { property string title: "${title}" }\n`,
  "parts/Hand.qml": "import QtQuick 2.15\nItem {}\n",
  "parts/hand.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, title.length]),
});

export type Files = Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;

/** A folder for a test, and a web server for the `site` folder in it. */
export const createHost = () => {
  const folder = mkdtempSync(join(tmpdir(), "quilm-dashboard-test-"));
  const site = join(folder, "site");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const file = Bun.file(join(site, new URL(url).pathname));

      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });

  return {
    folder,
    site,
    address: `${server.url.origin}/clock/`,
    channelFolder: join(site, "clock"),
    list: () => readdirSync(join(site, "clock")).sort(),
    publish: (version: string, files: Files = createFiles(version), privateKeys: readonly string[] = []) => {
      const source = join(folder, "source", version);

      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(source, path)), { recursive: true });
        writeFileSync(join(source, path), content);
      }

      return publishUpdate({
        id: ID,
        version,
        entry: "Root.qml",
        source,
        channelFolder: join(site, "clock"),
        privateKeys,
      }).revision;
    },
    close: async () => {
      await server.stop(true);
      rmSync(folder, { recursive: true, force: true });
    },
  };
};

export type Host = ReturnType<typeof createHost>;

/** A browser with its own cookies. */
const createBrowser = (app: ReturnType<typeof createApp>["app"], address: string, url: string) => {
  const cookies = new Map<string, string>();

  return {
    cookies,
    send: async (
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = { Origin: url, "X-Forwarded-For": address },
    ) => {
      const isForm = body instanceof FormData;
      const text = body === undefined || isForm ? undefined : JSON.stringify(body);
      const response = await app.handle(
        new Request(`${url}${path}`, {
          method,
          headers: {
            ...headers,
            ...(cookies.size > 0 && { Cookie: [...cookies].map((pair) => pair.join("=")).join("; ") }),
            ...(text !== undefined && {
              "Content-Type": "application/json",
              "Content-Length": String(Buffer.byteLength(text)),
            }),
          },
          ...(isForm ? { body } : text !== undefined && { body: text }),
        }),
      );

      for (const text of response.headers.getSetCookie()) {
        const { name, value, maxAge } = Bun.Cookie.parse(text);

        if (maxAge === 0) cookies.delete(name);
        else cookies.set(name, value);
      }

      return response;
    },
  };
};

export type Browser = ReturnType<typeof createBrowser>;

export const readJson = async <Body>(answer: Pick<Response, "json"> | Promise<Pick<Response, "json">>) =>
  (await (await answer).json()) as Body;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** What an authenticator app shows for the address in the QR code. */
export const getCode = (address: string, at = Date.now()) => {
  const bits = [...(new URL(address).searchParams.get("secret") ?? "")]
    .map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const step = Buffer.alloc(8);

  step.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));

  const hash = createHmac("sha1", key).update(step).digest();
  const start = (hash.at(-1) ?? 0) & 15;

  return String((hash.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, "0");
};

type Channel = Pick<ChannelConfig, "name" | "organization">;

const SECRET = "a secret that is only for the tests";

const CLOCK = { name: "clock", organization: "acme" };

let dashboards = 0;

/** The dashboard, and a browser for its first owner. */
export const createDashboard = (
  host: Host,
  {
    address = host.address,
    channels = [CLOCK],
    database = openDatabase(":memory:"),
    names,
    store,
    url = URL_OF_DASHBOARD,
  }: {
    address?: string;
    channels?: readonly Channel[];
    database?: Database;
    names?: Names;
    store?: Storage;
    url?: string;
  } = {},
) => {
  const vault = createVault(SECRET);
  const outside = createOutside(url, names);
  const webhooks = createWebhooks({ database, vault, outside });
  const storage = { type: "folder" as const, path: host.channelFolder };
  const { app, join } = createApp({
    database,
    url,
    secret: SECRET,
    vault,
    outside,
    channels: channels.map((channel) =>
      openChannel({ ...channel, id: ID, address, storage }, database, webhooks.tell, store),
    ),
    webhooks,
    pages: `${host.folder}/pages`,
    isProxy: () => false,
  });
  // Better Auth counts the attempts of an address for the whole process, and the tests share it.
  const visitor = `10.0.${dashboards >> 8}.${dashboards++ & 255}`;
  const openBrowser = () => createBrowser(app, visitor, url);
  const owner = openBrowser();
  const getSetupCode = () => join.getSetupPath()?.split("=")[1] ?? "";

  const invite = (organization: string, email: string, role: string, inviter = owner) =>
    inviter.send("POST", `/api/organizations/${organization}/invitations`, { email, role });

  return {
    ...owner,
    app,
    owner,
    database,
    vault,
    outside,
    webhooks,
    getSetupCode,
    openBrowser,
    invite,
    createAccount: () => owner.send("POST", `/api/setup/${getSetupCode()}/account`, ACCOUNT),
    /** A browser of another person, who came with an invitation. */
    createPerson: async (role: string, name = role, organization = "acme") => {
      const { id } = await readJson<{ id: string }>(invite(organization, `${name}@example.com`, role));
      const browser = openBrowser();

      await browser.send("POST", `/api/invitations/${id}/account`, { name, password: ACCOUNT.password });

      return browser;
    },
    read: () => readJson<ChannelDetails>(owner.send("GET", "/api/channels/clock")),
    upload: (version: string, files: Files = createFiles(version), browser = owner) => {
      const form = new FormData();

      form.set("version", version);
      for (const [path, content] of Object.entries(files)) {
        form.append("paths", path);
        form.append("files", new File([content], path.split("/").at(-1) ?? ""));
      }

      return browser.send("POST", "/api/channels/clock/versions", form);
    },
  };
};

/** A form with a PNG, or only with its start. */
export const createPicture = ({ width = PICTURE_SIZE, height = PICTURE_SIZE, bytes = 100 } = {}) => {
  const png = new Uint8Array(bytes);
  const size = new DataView(png.buffer);
  const form = new FormData();

  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  size.setUint32(16, width);
  size.setUint32(20, height);
  form.set("picture", new File([png], "picture.png", { type: "image/png" }));

  return form;
};
