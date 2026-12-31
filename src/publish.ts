import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const API = 1;

const ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

const REVISION = /^[a-f0-9]{16,64}$/;

const ENTRY = /^[A-Z][A-Za-z0-9_]*\.qml$/;

// GitHub Pages leaves out names that start with a dot or an underscore, and Windows cannot keep a name that ends with a dot.
const SERVABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;

export type Update = {
  /** The identifier of the app, as in its manifest. */
  readonly id: string;
  /** Three numbers, for example `1.0.1`. */
  readonly version: string;
  /** The root file of the app, for example `Root.qml`. It is directly in `source`. */
  readonly entry: string;
  /** The folder with the built app. */
  readonly source: string;
  /** Paths in `source`, with forward slashes. Without it, all the files whose path has no name that starts with a dot. */
  readonly files?: readonly string[] | undefined;
  /** 16 to 64 lowercase hexadecimal characters. Without it, a hash of the names and the contents of the files. */
  readonly revision?: string | undefined;
  /** The local folder that the host serves at the `channel` address of the launcher. */
  readonly channelFolder: string;
};

export type PublishedUpdate = {
  readonly revision: string;
  /** The folder with the files of this revision. */
  readonly folder: string;
};

type AppFile = { readonly path: string; readonly bytes: Uint8Array };

export const listFiles = (folder: string) =>
  [...new Bun.Glob("**/*").scanSync(folder)].map((path) => path.replaceAll("\\", "/"));

const readFiles = (folder: string, paths: readonly string[]): AppFile[] =>
  [...new Set(paths)].sort().map((path) => ({ path, bytes: readFileSync(join(folder, path)) }));

const hashFiles = (files: readonly AppFile[]) => {
  const hash = createHash("sha256");

  for (const { path, bytes } of files) hash.update(`${path}\0${bytes.length}\0`).update(bytes);

  return hash.digest("hex");
};

const hashFolder = (folder: string) => hashFiles(readFiles(folder, listFiles(folder)));

const check = (name: string, value: string, pattern: RegExp) => {
  if (!pattern.test(value)) throw new Error(`Invalid ${name}: ${JSON.stringify(value)}`);
};

/** Writes a new revision, and then names it in `current.json`. It keeps the older revisions. */
export const publishUpdate = (update: Update): PublishedUpdate => {
  const { id, version, entry, source, channelFolder } = update;
  const paths = update.files ?? listFiles(source);

  check("id", id, ID);
  check("version", version, VERSION);
  check("entry", entry, ENTRY);

  for (const path of paths) {
    for (const name of path.split("/")) check(`file name in ${path}`, name, SERVABLE_NAME);
  }

  if (!paths.includes(entry)) throw new Error(`The files do not include the entry ${entry}`);

  const files = readFiles(source, paths);
  const contentHash = hashFiles(files);
  const revision = update.revision ?? contentHash.slice(0, 24);

  check("revision", revision, REVISION);

  const folder = join(channelFolder, revision);

  if (!existsSync(folder)) {
    // Only a complete folder gets the name of the revision, also when an earlier run stopped halfway.
    const unfinished = join(channelFolder, `.${revision}`);

    rmSync(unfinished, { recursive: true, force: true });

    for (const { path, bytes } of files) {
      const target = join(unfinished, path);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }

    if (hashFolder(unfinished) !== contentHash) throw new Error(`The disk changed the files of revision ${revision}`);

    renameSync(unfinished, folder);
  } else if (hashFolder(folder) !== contentHash) {
    throw new Error(`Revision ${revision} is already published with other files`);
  }

  writeFileSync(
    join(channelFolder, "current.json"),
    `${JSON.stringify({ id, api: API, version, revision })}\n`,
  );

  return { revision, folder };
};
