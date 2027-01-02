import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readAtMost } from "./answer.js";
import { listFiles } from "./publish.js";
import type { StorageConfig } from "./config.js";
import { withDeadline } from "./deadline.js";
import { createGitHubStorage } from "./github.js";
import { Problem } from "./problem.js";
import { runEach } from "./queue.js";

/** An address for one change works for as long as the change can take. */
const LINK_SECONDS = 5 * 60;

/** S3 answers a change with nothing, and everything that it refuses with a short reason. */
const ANSWER_BYTES = 64 * 1024;

export type StoredFile = { readonly path: string; readonly bytes: Uint8Array };

/** The files of a channel at one moment. Paths have forward slashes and start at the channel. */
export type Snapshot = {
  readonly paths: readonly string[];
  /** It gives `null` for a file that is not there, or that has more bytes than `most`. */
  readonly read: (path: string, most?: number) => Promise<Uint8Array | null>;
};

export type Storage = {
  readonly open: () => Promise<Snapshot>;
  /**
   * Nobody can see the last file before all the others are complete. The snapshot is the one that led to the change.
   * GitHub refuses the change when the last file is different by now, and the other two have no way to do that.
   */
  readonly write: (files: readonly StoredFile[], message: string, seen: Snapshot) => Promise<void>;
  readonly remove: (path: string, message: string, seen: Snapshot) => Promise<void>;
};

const createFolderStorage = (folder: string): Storage => ({
  open: async () => ({
    paths: existsSync(folder) ? listFiles(folder) : [],
    read: async (path, most = Number.POSITIVE_INFINITY) => {
      const size = statSync(join(folder, path), { throwIfNoEntry: false })?.size;

      return size !== undefined && size <= most ? readFileSync(join(folder, path)) : null;
    },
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
  const host = "The S3 storage";

  // Nothing can stop a request of the client of Bun, and a late change would undo what someone does after it.
  const send = (
    path: string,
    changes: number,
    init: { method: "GET" | "PUT" | "DELETE"; body?: Uint8Array<ArrayBuffer> },
    most = ANSWER_BYTES,
  ) =>
    withDeadline({ host, changes }, async (signal) => {
      const address = client.presign(prefix + path, { method: init.method, expiresIn: LINK_SECONDS });
      const response = await fetch(address, { ...init, signal, headers: { "content-type": Bun.file(path).type } });

      if (response.ok) return readAtMost(response, most);
      if (init.method === "GET" && response.status === 404) return null;

      const answer = await readAtMost(response, ANSWER_BYTES);
      const reason = /<Code>([^<]+)/.exec(answer?.toString() ?? "")?.[1] ?? response.statusText;

      throw new Problem(
        502,
        `${host} refused the ${init.method === "GET" ? "request" : "change"}: ${reason} (${response.status})`,
      );
    });

  const writeFile = async ({ path, bytes }: StoredFile, changes: number) => {
    await send(path, changes, { method: "PUT", body: new Uint8Array(bytes) });
  };

  const listPaths = async () => {
    const paths: string[] = [];
    let continuationToken: string | undefined;

    do {
      const token = continuationToken;
      const page: Bun.S3ListObjectsResponse = await withDeadline({ host }, () =>
        client.list({ prefix, ...(token && { continuationToken: token }) }),
      );

      for (const { key } of page.contents ?? []) paths.push(key.slice(prefix.length));
      continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
    } while (continuationToken);

    return paths;
  };

  return {
    open: async () => {
      const paths = await listPaths();
      const known = new Set(paths);

      return {
        paths,
        // The file can be larger by now than in the list, so its size there would prove nothing.
        read: async (path, most = Number.POSITIVE_INFINITY) =>
          known.has(path) ? send(path, 0, { method: "GET" }, most) : null,
      };
    },
    write: async (files) => {
      const last = files.at(-1);
      // The files share one connection to the internet, so a small one can take as long as a large one next to it.
      const size = files.reduce((sum, { bytes }) => sum + bytes.length, 0);

      await runEach(files.slice(0, -1), (file) => writeFile(file, size));
      if (last) await writeFile(last, size);
    },
    remove: async (path) => {
      await send(path, 1, { method: "DELETE" });
    },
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
