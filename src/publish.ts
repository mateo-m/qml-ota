import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { type AppFile, type LinkedApp, linkApp } from "./link.js";
import { signRelease } from "./sign.js";

const API = 1;

const ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

export const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const REVISION = /^[a-f0-9]{16,64}$/;

const ENTRY = /^[A-Z][A-Za-z0-9_]*\.qml$/;

// GitHub Pages leaves out names that start with a dot or an underscore, and Windows cannot keep a name that ends with a dot.
export const SERVABLE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;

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
  /** The texts of the private keys that sign the update. Without one, the update has no signature. */
  readonly privateKeys?: readonly string[] | undefined;
};

export type PublishedUpdate = {
  readonly revision: string;
  /** The folder with the files of this revision. */
  readonly folder: string;
  /** The files that a launcher with a public key cannot open, and why. */
  readonly leftOut: LinkedApp["leftOut"];
  /** The places where a launcher with a public key can show something else, with the file and the line. */
  readonly warnings: LinkedApp["warnings"];
};

export const listFiles = (folder: string) =>
  [...new Bun.Glob("**/*").scanSync(folder)].map((path) => path.replaceAll("\\", "/"));

const readFiles = (folder: string, paths: readonly string[]): AppFile[] =>
  [...new Set(paths)].sort().map((path) => ({ path, bytes: readFileSync(join(folder, path)) }));

// The start of a key in the PEM format, also in the quotes of some code.
const PRIVATE_KEY = /PRIVATE KEY-----(?:\\[nr]|[\s"'`+,\\])*[A-Za-z0-9+/]{16}/;

// CMake writes these lines. With `prefer`, Qt 6 takes the types of the folder from the installed app and not from the update. Qt never finds a `plugin` over HTTP, and then opens nothing.
const removeInstalled = ({ path, bytes }: AppFile): AppFile =>
  basename(path) === "qmldir"
    ? {
        path,
        bytes: Buffer.from(
          Buffer.from(bytes)
            .toString("latin1")
            .replace(/^[ \t]*(?:prefer|(?:optional[ \t]+)?plugin)[ \t].*$/gm, ""),
          "latin1",
        ),
      }
    : { path, bytes };

const hashFiles = (files: readonly AppFile[]) => {
  const hash = createHash("sha256");

  for (const { path, bytes } of files) hash.update(`${path}\0${bytes.length}\0`).update(bytes);

  return hash.digest("hex");
};

const hashFolder = (folder: string) => hashFiles(readFiles(folder, listFiles(folder)));

const check = (name: string, value: string, pattern: RegExp) => {
  if (!pattern.test(value)) throw new Error(`Invalid ${name}: ${JSON.stringify(value)}`);
};

/** The signed copy of a revision, next to its folder. */
export const nameSignedFile = (revision: string) => `${revision}.signed.json`;

/** Writes a new revision, and then names it in `current.json`. It keeps the older revisions. */
export const publishUpdate = (update: Update): PublishedUpdate => {
  const { id, version, entry, source, channelFolder, privateKeys = [] } = update;
  const paths = update.files ?? listFiles(source);

  check("id", id, ID);
  check("version", version, VERSION);
  check("entry", entry, ENTRY);

  for (const path of paths) {
    for (const name of path.split("/")) check(`file name in ${path}`, name, SERVABLE_NAME);
  }

  if (!paths.includes(entry)) throw new Error(`The files do not include the entry ${entry}`);

  const files = readFiles(source, paths).map(removeInstalled);
  const contentHash = hashFiles(files);
  const revision = update.revision ?? contentHash.slice(0, 24);

  check("revision", revision, REVISION);

  if (files.some(({ bytes }) => PRIVATE_KEY.test(Buffer.from(bytes).toString("latin1")))) {
    throw new Error("The files of the update include a private key");
  }

  const linked = privateKeys.length > 0 ? linkApp(files, entry) : undefined;
  const signed = linked && signRelease({ id, api: API, version, revision, files: linked.files }, privateKeys);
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

  if (signed) writeFileSync(join(channelFolder, nameSignedFile(revision)), signed);

  const release = `${JSON.stringify({ id, api: API, version, revision })}\n`;

  // `current.json` only knows the newest version. This copy keeps the version number of each revision, for the way back.
  writeFileSync(join(channelFolder, `${revision}.json`), release);
  writeFileSync(join(channelFolder, "current.json"), release);

  return { revision, folder, leftOut: linked?.leftOut ?? [], warnings: linked?.warnings ?? [] };
};
