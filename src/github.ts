import { readAtMost } from "./answer.js";
import type { StorageConfig } from "./config.js";
import { withDeadline } from "./deadline.js";
import { Problem } from "./problem.js";
import { runEach } from "./queue.js";
import type { Snapshot, Storage, StoredFile } from "./storage.js";

type GitHubConfig = Extract<StorageConfig, { type: "github" }>;

type Tree = {
  readonly truncated: boolean;
  readonly tree: readonly {
    readonly path: string;
    readonly type: string;
    readonly sha: string;
    /** Only a file has one. */
    readonly size?: number;
  }[];
};

type NewEntry = { readonly path: string; readonly mode: "100644"; readonly type: "blob" } & (
  { readonly sha: string | null } | { readonly content: string }
);

const CONFLICT = "Someone else changed the branch at the same moment. Try again.";

/** `current.json` and its copies have at most this size. */
const RELEASE_BYTES = 1024;

/** GitHub lists at most 100,000 files at once, with about 200 bytes, the path and the name of the repository for each. */
const ANSWER_BYTES = 40 * 1024 * 1024;

const REFUSAL_BYTES = 64 * 1024;

const readMessage = (bytes: Uint8Array | null) => {
  try {
    return (JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as { message?: string }).message;
  } catch {
    return undefined;
  }
};

const readText = (bytes: Uint8Array) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
};

export const createGitHubStorage = ({ repository, branch = "gh-pages", path: folder }: GitHubConfig): Storage => {
  const root = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;
  const prefix = `${folder}/`;
  // Git names a blob after its content, so an entry never gets old.
  const releases = new Map<string, Uint8Array>();
  let last: { readonly commit: string; readonly snapshot: Snapshot } | null = null;
  // The folders of the last snapshot, and of the tries since then that failed. Git names a folder after its content too.
  const folders = new Map<string, Tree>();

  const ref = `heads/${branch.split("/").map(encodeURIComponent).join("/")}`;

  const send = (
    path: string,
    init: { method?: string; body?: string } = {},
    { accept = "application/vnd.github+json", most = ANSWER_BYTES } = {},
  ) =>
    withDeadline({ host: "GitHub", changes: init.body?.length ?? 0 }, async (signal) => {
      const response = await fetch(root + path, {
        ...init,
        signal,
        headers: {
          Accept: accept,
          Authorization: `Bearer ${process.env.GITHUB_TOKEN ?? ""}`,
          "User-Agent": "quilm",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });

      if (response.ok) {
        const bytes = await readAtMost(response, most);

        if (bytes) return bytes;

        throw new Problem(502, `GitHub sent too much for ${repository}`);
      }

      if (init.method === "PATCH" && response.status === 422) {
        throw new Problem(409, CONFLICT);
      }

      const message = readMessage(await readAtMost(response, REFUSAL_BYTES)) ?? response.statusText;

      throw new Problem(502, `GitHub refused the request for ${repository}: ${message} (${response.status})`);
    });

  const parse = <Answer>(bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as Answer;

  const get = async <Answer>(path: string) => parse<Answer>(await send(path));

  const post = async <Answer>(path: string, body: unknown, method = "POST") =>
    parse<Answer>(await send(path, { method, body: JSON.stringify(body) }));

  const readHead = async () => (await get<{ object: { sha: string } }>(`/git/ref/${ref}`)).object.sha;

  const readBlob = async ({ sha, size }: { readonly sha: string; readonly size: number }) => {
    const known = releases.get(sha);

    if (known) return known;

    const bytes = await send(`/git/blobs/${sha}`, {}, { accept: "application/vnd.github.raw+json", most: size });

    if (bytes.length <= RELEASE_BYTES) releases.set(sha, bytes);

    return bytes;
  };

  const createEntry = async ({ path, bytes }: StoredFile): Promise<NewEntry> => {
    const entry = { path: prefix + path, mode: "100644", type: "blob" } as const;
    const content = readText(bytes);

    // GitHub allows about 80 new objects a minute, and text can go in the tree without an object of its own.
    if (content !== null) return { ...entry, content };

    const blob = { content: Buffer.from(bytes).toString("base64"), encoding: "base64" };

    return { ...entry, sha: (await post<{ sha: string }>("/git/blobs", blob)).sha };
  };

  /** GitHub cuts off the list of a large branch, and then wants a request for each folder. */
  const listFolder = async (sha: string, folder: string, seen: Set<string>): Promise<Tree["tree"]> => {
    const addFolder = ({ tree }: Tree) => tree.map((item) => ({ ...item, path: folder + item.path }));
    const all = folders.get(sha) ?? (await get<Tree>(`/git/trees/${sha}?recursive=1`));

    if (!all.truncated) {
      if (folder !== "") folders.set(sha, all);
      seen.add(sha);

      return addFolder(all);
    }

    const level = await get<Tree>(`/git/trees/${sha}`);

    if (level.truncated) throw new Problem(502, `${repository} has a folder with too many files for GitHub to list`);

    const items = addFolder(level);
    const next = items.filter(
      ({ type, path }) => type === "tree" && (path.startsWith(prefix) || prefix.startsWith(`${path}/`)),
    );

    return [...items, ...(await runEach(next, ({ sha, path }) => listFolder(sha, `${path}/`, seen))).flat()];
  };

  const openAt = async (head: string) => {
    if (last?.commit === head) return last.snapshot;

    const seen = new Set<string>();
    const files = await listFolder(head, "", seen);

    for (const sha of folders.keys()) if (!seen.has(sha)) folders.delete(sha);

    const blobs = new Map(
      files
        .filter(({ type, path }) => type === "blob" && path.startsWith(prefix))
        .map(({ path, sha, size = 0 }) => [path.slice(prefix.length), { sha, size }]),
    );
    const snapshot: Snapshot = {
      paths: [...blobs.keys()],
      read: async (path, most = Number.POSITIVE_INFINITY) => {
        const blob = blobs.get(path);

        return blob && blob.size <= most ? readBlob(blob) : null;
      },
    };

    last = { commit: head, snapshot };

    return snapshot;
  };

  /** The last path is the one that decides what a launcher gets. */
  const commit = async (entries: readonly NewEntry[], message: string, lastPath: string, seen: Snapshot) => {
    const parent = await readHead();
    const now = await openAt(parent);

    // GitHub refuses only a change that comes after this head, and not one between the snapshot and this head.
    if (now !== seen) {
      const [before, after] = await Promise.all([seen.read(lastPath), now.read(lastPath)]);

      if (before === null || after === null ? before !== after : !Buffer.from(before).equals(after)) {
        throw new Problem(409, CONFLICT);
      }
    }

    const { tree: base } = await get<{ tree: { sha: string } }>(`/git/commits/${parent}`);
    const tree = await post<{ sha: string }>("/git/trees", { base_tree: base.sha, tree: entries });

    // The same version again changes no file, and an empty commit would only start another deployment.
    if (tree.sha === base.sha) return;

    const created = await post<{ sha: string }>("/git/commits", { message, tree: tree.sha, parents: [parent] });

    await post(`/git/refs/${ref}`, { sha: created.sha }, "PATCH");
  };

  return {
    open: async () => openAt(await readHead()),
    write: async (files, message, seen) => {
      const lastPath = files.at(-1)?.path;

      if (lastPath === undefined) return;

      const entries: NewEntry[] = [];

      for (const file of files) entries.push(await createEntry(file));

      await commit(entries, message, lastPath, seen);
    },
    remove: (path, message, seen) =>
      commit([{ path: prefix + path, mode: "100644", type: "blob", sha: null }], message, path, seen),
  };
};
