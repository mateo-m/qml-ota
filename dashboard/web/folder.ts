import { hasPrivateKey } from "../../src/secret.js";
import { MB, UPLOAD_MB } from "../shared/limits.ts";
import { Failure } from "./api.ts";

type Item = { readonly path: string; readonly file: File };

/** The files of one version, with their paths inside the folder. */
export type Folder = { readonly name: string; readonly items: readonly Item[]; readonly left: number };

const create = (name: string, items: readonly Item[]): Folder => {
  const kept = items.filter(({ path }) => !path.split("/").some((part) => part.startsWith(".")));

  return { name, items: kept, left: items.length - kept.length };
};

/** What keeps a folder from an upload. The server only closes the connection when a folder is too large. */
export const findProblem = (folder: Folder | null) => {
  if (!folder || folder.items.length === 0) return "Choose a folder with at least one file.";

  const size = folder.items.reduce((sum, { file }) => sum + file.size, 0);

  return size > UPLOAD_MB * MB
    ? `This folder has ${Math.ceil(size / MB)} MB, and an upload can have ${UPLOAD_MB} MB. Take out the files that your app does not need.`
    : null;
};

/** Stops an upload with a private key before it leaves this computer. */
export const refuseSecrets = async ({ items }: Folder) => {
  // One after the other, because a folder can be large.
  for (const { path, file } of items) {
    const bytes = await file.arrayBuffer().catch(() => {
      throw new Failure(`Your browser cannot read ${path} any more. Choose the folder again.`);
    });

    if (hasPrivateKey(new Uint8Array(bytes))) {
      throw new Failure(
        `${path} has a private key. Nothing was uploaded. Take it out of the folder, and choose the folder again.`,
      );
    }
  }
};

/** From a field that chooses a folder. Each path starts with the name of that folder. */
export const readChosen = (files: Iterable<File>) => {
  const items = [...files].map((file) => ({ path: file.webkitRelativePath.split("/").slice(1).join("/"), file }));
  const [first] = files;

  return first ? create(first.webkitRelativePath.split("/")[0] ?? "", items) : null;
};

const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;
const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;

const listEntries = async (folder: FileSystemDirectoryEntry) => {
  const reader = folder.createReader();
  const entries: FileSystemEntry[] = [];

  // The browser gives the entries in parts, and an empty part is the end.
  for (;;) {
    const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));

    if (part.length === 0) return entries;
    entries.push(...part);
  }
};

const readEntry = async (entry: FileSystemEntry, parent: string): Promise<Item[]> => {
  const path = `${parent}${entry.name}`;

  if (isFile(entry)) return [{ path, file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)) }];
  if (!isFolder(entry)) return [];

  const entries = await listEntries(entry);

  return (await Promise.all(entries.map((entry) => readEntry(entry, `${path}/`)))).flat();
};

/** From a drop. One folder gives its content, and single files are the content themselves. */
export const readDropped = async ({ items }: DataTransfer) => {
  // The browser empties the list after the event, so this has to come before the first wait.
  const entries = [...items].map((item) => item.webkitGetAsEntry()).filter((entry) => entry !== null);
  const [first] = entries;

  if (!first) return null;

  const inside = entries.length === 1 && isFolder(first) ? await listEntries(first) : entries;
  const files = (await Promise.all(inside.map((entry) => readEntry(entry, "")))).flat();

  return create(inside === entries ? "" : first.name, files);
};
