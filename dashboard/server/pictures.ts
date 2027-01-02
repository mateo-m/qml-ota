import { and, eq, exists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { Problem } from "../../src/problem.js";
import { PICTURE_SIZE } from "../shared/limits.ts";
import type { Database } from "./database.ts";
import type { Opened } from "./organizations.ts";
import { member, picture } from "./schema.ts";

/** More than such a picture takes without any compression. */
const MOST_BYTES = 160 * 1024;

/** The signature, and the start of the chunk with the size. */
const PNG_START = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

type Owner = { readonly userId: string } | { readonly organizationId: string };

const isOwner = (owner: Owner) =>
  "userId" in owner ? eq(picture.userId, owner.userId) : eq(picture.organizationId, owner.organizationId);

export const findPicture = (database: Database, owner: Owner) =>
  database.select({ id: picture.id }).from(picture).where(isOwner(owner)).get()?.id ?? null;

const readPng = async (file: File) => {
  const bytes = file.size <= MOST_BYTES ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
  const isPng = bytes.length > PNG_START.length + 8 && bytes.subarray(0, PNG_START.length).equals(PNG_START);

  if (!isPng || bytes.readUInt32BE(16) !== PICTURE_SIZE || bytes.readUInt32BE(20) !== PICTURE_SIZE) {
    throw new Problem(422, "The dashboard cannot use this picture. Choose it again.");
  }

  return bytes;
};

export const savePicture = async (database: Database, owner: Owner, file: File) => {
  const bytes = await readPng(file);
  const id = crypto.randomUUID();

  database.transaction((transaction) => {
    transaction.delete(picture).where(isOwner(owner)).run();
    transaction
      .insert(picture)
      .values({ id, ...owner, bytes })
      .run();
  });

  return { id };
};

/** Says whether there was one. */
export const removePicture = (database: Database, owner: Owner) =>
  database.delete(picture).where(isOwner(owner)).returning({ id: picture.id }).all().length > 0;

/** The picture, when the viewer meets its person or its organization on a page. */
export const readPicture = (database: Database, id: string, viewer: Opened) => {
  const mine = alias(member, "mine");
  const isShared = exists(
    database
      .select({ id: mine.id })
      .from(mine)
      .innerJoin(member, eq(member.organizationId, mine.organizationId))
      .where(
        and(
          eq(mine.userId, viewer.id),
          viewer.ssoOrganizationId === null ? undefined : eq(mine.organizationId, viewer.ssoOrganizationId),
          or(eq(member.userId, picture.userId), eq(member.organizationId, picture.organizationId)),
        ),
      ),
  );
  const found = database
    .select({ bytes: picture.bytes })
    .from(picture)
    .where(and(eq(picture.id, id), viewer.isAdmin ? undefined : or(eq(picture.userId, viewer.id), isShared)))
    .get();

  if (!found) throw new Problem(404, "This picture does not exist.");

  return found.bytes;
};
