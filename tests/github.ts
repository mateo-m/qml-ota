import { createHash } from "node:crypto";

const readJson = async <Body>(request: Request) => (await request.json()) as Body;

type Tree = ReadonlyMap<string, string>;

type Entry = { readonly path: string; readonly sha?: string | null; readonly content?: string };

const hash = (content: string | Uint8Array) => createHash("sha1").update(content).digest("hex");

const encode = (text: string) => new TextEncoder().encode(text);

/** The second one has a character that an address uses for something else. */
const BRANCHES = ["gh-pages", "feature/release#1"];

/** The part of the GitHub API that the storage uses, with one repository in memory. */
export const createGitHub = (token: string) => {
  const blobs = new Map<string, Uint8Array<ArrayBuffer>>();
  const trees = new Map<string, Tree>();
  const commits = new Map<
    string,
    { readonly tree: string; readonly parents: readonly string[]; readonly message: string }
  >();
  const requests: string[] = [];
  let beforeMove: (() => void) | null = null;
  let mostListed = Number.POSITIVE_INFINITY;
  let mostInFolder = Number.POSITIVE_INFINITY;
  let allowed = Number.POSITIVE_INFINITY;

  const addBlob = (bytes: Uint8Array<ArrayBuffer>) => {
    const sha = hash(bytes);

    blobs.set(sha, bytes);

    return sha;
  };

  const addTree = (tree: Tree) => {
    const sha = hash(JSON.stringify([...tree].sort()));

    trees.set(sha, tree);

    return sha;
  };

  const addCommit = (tree: string, parents: readonly string[], message: string) => {
    const sha = hash(JSON.stringify([tree, parents, message]));

    commits.set(sha, { tree, parents, message });

    return sha;
  };

  let head = addCommit(addTree(new Map([["README.md", addBlob(encode("other files"))]])), [], "first");

  /** GitHub takes the name of a commit too. */
  const readTree = (name: string): Tree => trees.get(commits.get(name)?.tree ?? name) ?? new Map<string, string>();

  const listFiles = (tree: Tree) =>
    [...tree].map(([path, sha]) => ({ path, type: "blob", sha, size: blobs.get(sha)?.length }));

  const listFolders = (tree: Tree) => {
    const folders = new Map<string, Map<string, string>>();

    for (const [path, sha] of tree) {
      const [folder = "", ...rest] = path.split("/");

      if (rest.length > 0)
        folders.set(folder, (folders.get(folder) ?? new Map<string, string>()).set(rest.join("/"), sha));
    }

    return [...folders].map(([path, files]) => ({ path, type: "tree", sha: addTree(files) }));
  };

  const addEntries = (base: Tree, entries: readonly Entry[]) => {
    const tree = new Map(base);

    for (const { path, sha, content } of entries) {
      if (content !== undefined) tree.set(path, addBlob(encode(content)));
      else if (sha) tree.set(path, sha);
      else tree.delete(path);
    }

    return addTree(tree);
  };

  const answer = async (request: Request) => {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.replace("/repos/octocat/updates/git", "");
    const [, kind, sha = ""] = path.split("/");

    requests.push(`${request.method} /${kind}`);

    if (request.headers.get("authorization") !== `Bearer ${token}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }

    if (allowed <= 0) return Response.json({ message: "API rate limit exceeded" }, { status: 403 });
    allowed -= 1;

    if (kind?.startsWith("ref") && !BRANCHES.includes(decodeURIComponent(path.split("/heads/")[1] ?? ""))) {
      return Response.json({ message: "Not Found" }, { status: 404 });
    }

    if (request.method === "GET") {
      switch (kind) {
        case "ref":
          return Response.json({ object: { sha: head } });
        case "commits":
          return Response.json({ tree: { sha: commits.get(sha)?.tree } });
        case "blobs":
          return new Response(blobs.get(sha));
        case "trees": {
          const files = listFiles(readTree(sha));

          if (searchParams.has("recursive")) {
            return Response.json({ truncated: files.length > mostListed, tree: files.slice(0, mostListed) });
          }

          const level = [...files.filter(({ path }) => !path.includes("/")), ...listFolders(readTree(sha))];

          return Response.json({ truncated: level.length > mostInFolder, tree: level.slice(0, mostInFolder) });
        }
      }
    }

    switch (kind) {
      case "blobs": {
        const { content } = await readJson<{ content: string }>(request);

        return Response.json({ sha: addBlob(new Uint8Array(Buffer.from(content, "base64"))) });
      }
      case "trees": {
        const { base_tree, tree } = await readJson<{ base_tree: string; tree: Entry[] }>(request);

        return Response.json({ sha: addEntries(trees.get(base_tree) ?? new Map<string, string>(), tree) });
      }
      case "commits": {
        const { tree, parents, message } = await readJson<{ tree: string; parents: string[]; message: string }>(
          request,
        );

        return Response.json({ sha: addCommit(tree, parents, message) });
      }
      case "refs": {
        const { sha: next } = await readJson<{ sha: string }>(request);

        beforeMove?.();

        if (!commits.get(next)?.parents.includes(head)) {
          return Response.json({ message: "Update is not a fast forward" }, { status: 422 });
        }

        head = next;

        return Response.json({ object: { sha: head } });
      }
    }

    return Response.json({ message: "Not Found" }, { status: 404 });
  };

  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });

  return {
    address: server.url.origin,
    requests,
    listPaths: () => [...readTree(head).keys()].sort(),
    getMessage: () => commits.get(head)?.message,
    changeFromOutside: (path = "other.txt") => {
      const tree = addEntries(readTree(head), [{ path, content: "from outside" }]);

      head = addCommit(tree, [head], "from outside");
    },
    setBeforeMove: (action: (() => void) | null) => {
      beforeMove = action;
    },
    /** GitHub cuts off a list with more files, and the list of a single folder too. */
    setMostListed: (most: number, inFolder = Number.POSITIVE_INFINITY) => {
      mostListed = most;
      mostInFolder = inFolder;
    },
    setMostRequests: (most: number) => {
      allowed = most;
    },
    close: () => server.stop(true),
  };
};
