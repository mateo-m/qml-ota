import { and, eq } from "drizzle-orm";

import type { Database } from "./database.ts";
import { findOrganizationId } from "./log.ts";
import { testDevice } from "./schema.ts";

/** The names of the test devices of a channel. Only the codes are public. */
export const openDeviceNames = (database: Database, slug: string, channel: string) => {
  // The settings can give a channel to another organization later, which must not read these names.
  const getOwner = () => findOrganizationId(database, slug) ?? "";
  const isOwn = () => and(eq(testDevice.organizationId, getOwner()), eq(testDevice.channel, channel));

  return {
    list: () =>
      new Map(
        database
          .select({ code: testDevice.code, name: testDevice.name })
          .from(testDevice)
          .where(isOwn())
          .all()
          .map(({ code, name }) => [code, name]),
      ),
    save: (code: string, name: string) =>
      database
        .insert(testDevice)
        .values({ organizationId: getOwner(), channel, code, name })
        .onConflictDoUpdate({
          target: [testDevice.organizationId, testDevice.channel, testDevice.code],
          set: { name },
        })
        .run(),
    remove: (code: string) =>
      database
        .delete(testDevice)
        .where(and(isOwn(), eq(testDevice.code, code)))
        .run(),
  };
};
