import { posix } from "node:path";

import type { Snapshot, StoredFile } from "../../src/storage.js";

const ICON = /^icon\.(png|svg|webp|jpe?g)$/i;

const LOGO = /^(app-?icon|logo)\.(png|svg|webp|jpe?g)$/i;

const IMAGE = /\.(png|svg|webp|jpe?g)$/i;

const MAX_BYTES = 1024 * 1024;

const readManifestIcon = (bytes: Uint8Array | null) => {
  if (!bytes) return null;

  try {
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as { icon?: unknown } | null;

    return typeof manifest?.icon === "string" ? posix.normalize(manifest.icon) : null;
  } catch {
    return null;
  }
};

const countFolders = (path: string) => path.split("/").length;

/** An icon next to `current.json` comes first, because the one of the app is often in its package and not in the update. */
export const readIcon = async (snapshot: Snapshot, revision: string | undefined): Promise<StoredFile | null> => {
  const named = revision ? readManifestIcon(await snapshot.read(`${revision}/manifest.json`)) : null;
  const images = snapshot.paths
    .filter((path) => revision !== undefined && path.startsWith(`${revision}/`) && IMAGE.test(path))
    .sort((first, second) => countFolders(first) - countFolders(second) || first.localeCompare(second));
  const path =
    snapshot.paths.find((path) => ICON.test(path)) ??
    images.find((path) => path === `${revision}/${named}`) ??
    images.find((path) => ICON.test(posix.basename(path))) ??
    images.find((path) => LOGO.test(posix.basename(path)));
  const bytes = path ? await snapshot.read(path) : null;

  return path && bytes && bytes.length <= MAX_BYTES ? { path, bytes } : null;
};
