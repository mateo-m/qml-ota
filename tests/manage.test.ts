import { expect, test } from "bun:test";

import { manageChannel } from "../src/manage.js";
import type { Storage } from "../src/storage.js";
import { answerEndlessly } from "./endless.js";

test("reads nothing outside the channel for a revision that is a path", async () => {
  const read: string[] = [];
  const storage: Storage = {
    open: async () => ({
      paths: [],
      read: async (path) => {
        read.push(path);

        return null;
      },
    }),
    write: async () => undefined,
    remove: async () => undefined,
  };
  const channel = manageChannel(
    {
      name: "clock",
      id: "org.example.clock",
      address: "http://127.0.0.1/clock/",
      storage: { type: "folder", path: "." },
    },
    storage,
  );

  await expect(channel.makeLive("../weather/current", 100)).rejects.toThrow(
    "This version is not on the host any more.",
  );
  expect(read).toEqual([]);
});

test("stops reading a host that sends more than a launcher takes", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answerEndlessly });
  const storage: Storage = {
    open: async () => ({ paths: [], read: async () => null }),
    write: async () => undefined,
    remove: async () => undefined,
  };
  const channel = manageChannel(
    {
      name: "clock",
      id: "org.example.clock",
      address: `${server.url.origin}/clock/`,
      storage: { type: "folder", path: "." },
    },
    storage,
  );

  try {
    expect((await channel.read(() => null)).served).toEqual({
      status: "error",
      reason: "It sends a file that no launcher accepts.",
    });
  } finally {
    await server.stop(true);
  }
});
