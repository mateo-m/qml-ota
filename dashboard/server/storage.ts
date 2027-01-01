import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { listFiles } from "../../src/publish.js";
import type { StorageConfig } from "./config.ts";
import { createGitHubStorage } from "./github.ts";

export type StoredFile = { readonly path: string; readonly bytes: Uint8Array };

/** The files of a channel at one moment. Paths have forward slashes and start at the channel. */
export type Snapshot = {
  readonly paths: readonly string[];
  /** It gives `null` for a file that is not there. */
  readonly read: (path: string) => Promise<Uint8Array | null>;
};

export type Storage = {
  readonly open: () => Promise<Snapshot>;
  /** Nobody can see the last file before all the others are complete. */
  readonly write: (files: readonly StoredFile[], message: string) => Promise<void>;
  readonly remove: (path: string, message: string) => Promise<void>;
};

const createFolderStorage = (folder: string): Storage => ({
  open: async () => ({
    paths: existsSync(folder) ? listFiles(folder) : [],
    read: async (path) => (existsSync(join(folder, path)) ? readFileSync(join(folder, path)) : null),
  }),
  write: async (files) => {
    for (const { path, bytes } of files) {
      const target = join(folder, path);
      const unfinished = join(dirname(target), `.${crypto.randomUUID()}`);

      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(unfinished, bytes);
      // A launcher that reads at this moment gets the old file or the new one, never a half.
      renameSync(unfinished, target);
    }
  },
  remove: async (path) => rmSync(join(folder, path), { force: true }),
});

const createS3Storage = (bucket: string, folder: string): Storage => {
  // Bun reads the keys, the endpoint and the region from the S3_* variables.
  const client = new Bun.S3Client({ bucket });
  const prefix = `${folder}/`;
  const writeFile = ({ path, bytes }: StoredFile) => client.write(prefix + path, bytes, { type: Bun.file(path).type });

  const listPaths = async () => {
    const paths: string[] = [];
    let continuationToken: string | undefined;

    do {
      const page: Bun.S3ListObjectsResponse = await client.list({
        prefix,
        ...(continuationToken && { continuationToken }),
      });

      for (const { key } of page.contents ?? []) paths.push(key.slice(prefix.length));
      continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
    } while (continuationToken);

    return paths;
  };

  return {
    open: async () => {
      const paths = await listPaths();
      const known = new Set(paths);

      return { paths, read: async (path) => (known.has(path) ? client.file(prefix + path).bytes() : null) };
    },
    write: async (files) => {
      const last = files.at(-1);

      await Promise.all(files.slice(0, -1).map(writeFile));
      if (last) await writeFile(last);
    },
    remove: async (path) => client.delete(prefix + path),
  };
};

export const createStorage = (config: StorageConfig): Storage => {
  switch (config.type) {
    case "folder":
      return createFolderStorage(config.path);
    case "s3":
      return createS3Storage(config.bucket, config.path);
    case "github":
      return createGitHubStorage(config);
  }
};
