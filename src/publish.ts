import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import {
  API,
  CURRENT,
  REVISION,
  type Release,
  VERSION,
  giveShare,
  isNothing,
  parseCurrent,
  writeCurrent,
  writeRelease,
} from "./current.js";
import { DEVICES, parseDevices } from "./devices.js";
import { readTrust } from "./launcher.js";
import { type AppFile, type LinkedApp, linkApp } from "./link.js";
import { readQml } from "./read.js";
import { hasPrivateKey } from "./secret.js";
import { createParts, readPublicKey, signRelease } from "./sign.js";
import { checkTrust } from "./trust.js";

const ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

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
  /**
   * The path of the QML file with the launcher, when it is not one of the files of the update.
   * A launcher must trust one of the keys that sign the update, if its `publicKeys` is a list of texts.
   */
  readonly launcher?: string | undefined;
  /**
   * The percentage of the devices that get this version, from 0 to 100. Without it, all devices do.
   * The others keep the live version. With 0, `current.json` stays as it is, and only test devices can get the version.
   */
  readonly share?: number | undefined;
};

export type PublishedUpdate = {
  readonly revision: string;
  /** The folder with the files of this revision. */
  readonly folder: string;
  /** The files that a launcher with a public key or with `keep` cannot open, and why. */
  readonly leftOut: LinkedApp["leftOut"];
  /** The launchers that trust only one key, or that refuse this update. */
  readonly keyWarnings: readonly string[];
  /** The places where a launcher with a public key or with `keep` can show something else, with the file and the line. */
  readonly warnings: LinkedApp["warnings"];
  /** Why a launcher with `keep` cannot keep this update. It downloads the update at each start then. */
  readonly keepProblem: string | null;
  /** The version for the devices outside the share. With `null`, they open the installed version. */
  readonly live: Release | null;
};

export const listFiles = (folder: string) =>
  [...new Bun.Glob("**/*").scanSync(folder)].map((path) => path.replaceAll("\\", "/"));

const readFiles = (folder: string, paths: readonly string[]): AppFile[] =>
  [...new Set(paths)].sort().map((path) => ({ path, bytes: readFileSync(join(folder, path)) }));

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

/** The list of the parts of a revision, for launchers that keep updates on the device. */
export const namePartsFile = (revision: string) => `${revision}.parts.json`;

const namePart = (hash: string) => `parts/${hash}.json`;

/** The files with the parts that a list names. */
export const listParts = (list: string) => {
  const { files } = JSON.parse(list) as { files: readonly { readonly hash: string }[] };

  if (files.length === 0 || !files.every(({ hash }) => /^[a-f0-9]{64}$/.test(hash)))
    throw new Error("No list of parts");

  return [...new Set(files.map(({ hash }) => namePart(hash)))];
};

/** All the files of a revision in a local channel, without its record. */
export const listRevision = (channelFolder: string, revision: string) => {
  const list = namePartsFile(revision);
  const files = listFiles(join(channelFolder, revision)).map((path) => `${revision}/${path}`);

  if (existsSync(join(channelFolder, nameSignedFile(revision)))) files.push(nameSignedFile(revision));
  if (existsSync(join(channelFolder, list)))
    files.push(list, ...listParts(readFileSync(join(channelFolder, list), "utf8")));

  return files;
};

/** A launcher that reads at this moment gets the old file or the new one, never a half. */
export const replaceFile = (path: string, content: string | Uint8Array) => {
  const unfinished = join(dirname(path), `.${crypto.randomUUID()}`);

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(unfinished, content);
  renameSync(unfinished, path);
};

type Identity = Omit<Parameters<typeof createParts>[0], "files">;

/** The parts of an app, or why it has none. It is still a good update without them. */
const makeParts = (release: Identity, link: () => LinkedApp, privateKeys: readonly string[]) => {
  try {
    const linked = link();

    return { linked, parts: createParts({ ...release, files: linked.files }, privateKeys), keepProblem: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const keepProblem = `Apps with "keep: true" cannot keep this update on the device. ${reason}`;

    return { linked: undefined, parts: undefined, keepProblem };
  }
};

/** The public keys with a signature in this file. */
export const readSigners = (bytes: Uint8Array | null) => {
  try {
    return Object.keys((JSON.parse(Buffer.from(bytes ?? []).toString()) as { signatures: object }).signatures);
  } catch {
    return [];
  }
};

const writeParts = (
  channelFolder: string,
  revision: string,
  { list, parts }: ReturnType<typeof createParts>,
  isSigned: boolean,
) => {
  const path = join(channelFolder, namePartsFile(revision));

  for (const [hash, text] of parts) replaceFile(join(channelFolder, namePart(hash)), text);

  // A launcher without a key opens the signed list too.
  if (isSigned || readSigners(existsSync(path) ? readFileSync(path) : null).length === 0) replaceFile(path, list);
};

const readLauncher = (path: string) => {
  const isFile = statSync(path, { throwIfNoEntry: false })?.isFile();
  const bytes = isFile ? readFileSync(path) : null;

  // `readTrust` skips a file with a mistake in its code.
  if (bytes) readQml(path, bytes.toString());

  const found = bytes ? readTrust([{ path, bytes }]) : [];

  if (found.length === 0 || found.some(({ keys }) => keys === null))
    throw new Error(
      "Cannot read publicKeys of the launcher. Give --launcher the path of the QML file with UpdateLoader, and write its publicKeys there as a list of texts",
    );

  return found;
};

/** Writes a new revision, and then names it in `current.json`. It keeps the older revisions. */
export const publishUpdate = (update: Update): PublishedUpdate => {
  const { id, version, entry, source, channelFolder, privateKeys = [], share = 100 } = update;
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
  if (isNothing({ version, revision })) throw new Error(`No update can have the revision ${revision}`);

  const readFile = (name: string) => {
    const path = join(channelFolder, name);

    return existsSync(path) ? readFileSync(path) : null;
  };

  const before = parseCurrent(readFile(CURRENT), id);
  const current = share === 0 ? before : giveShare(before, { version, revision }, share);
  const targets = [current.live, current.rollout, ...Object.values(parseDevices(readFile(DEVICES), id))];

  for (const target of targets) {
    if (!target || "channel" in target || target.revision !== revision || target.version === version) continue;

    // The signature and the parts name one version number, and a launcher refuses them for another one.
    throw new Error(
      `Devices get these files as version ${target.version}. Publish them with that version, or give the new version another --revision`,
    );
  }

  if (files.some(({ bytes }) => hasPrivateKey(bytes))) {
    throw new Error("The files of the update include a private key");
  }

  const signers = privateKeys.map(readPublicKey);
  const apps = update.launcher === undefined ? readTrust(files) : readLauncher(update.launcher);
  const keyWarnings = checkTrust(apps, signers);
  const removed = readSigners(readFile(nameSignedFile(revision))).filter((key) => !signers.includes(key));

  if (
    signers.length > 0 &&
    removed.length > 0 &&
    [before.live, before.rollout].some((now) => now?.revision === revision)
  )
    throw new Error(
      `Devices have this version now, with a signature of ${removed.join(" and ")}. An app that trusts only that key would refuse it without that signature. Sign it with that key too, or publish another version with another --revision`,
    );

  const release = { id, api: API, version, revision };
  const signed = privateKeys.length > 0 ? linkApp(files, entry) : undefined;
  const signedText = signed && signRelease({ ...release, files: signed.files }, privateKeys);
  const { linked, parts, keepProblem } = makeParts(release, () => signed ?? linkApp(files, entry), privateKeys);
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

  if (signedText) replaceFile(join(channelFolder, nameSignedFile(revision)), signedText);
  if (parts) writeParts(channelFolder, revision, parts, signers.length > 0);

  // `current.json` only knows the newest version. This copy keeps the version number of each revision, for the way back.
  writeFileSync(join(channelFolder, `${revision}.json`), writeRelease(id, release));
  if (share > 0) writeFileSync(join(channelFolder, CURRENT), writeCurrent(id, current));

  return {
    revision,
    folder,
    leftOut: (signed ?? linked)?.leftOut ?? [],
    keyWarnings,
    warnings: (signed ?? linked)?.warnings ?? [],
    keepProblem,
    live: current.live,
  };
};
