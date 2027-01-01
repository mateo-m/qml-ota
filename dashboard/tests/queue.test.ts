import { expect, test } from "bun:test";

import { runEach } from "../server/queue.ts";

test("keeps the order of the items", async () => {
  const items = Array.from({ length: 30 }, (_, index) => index);

  expect(
    await runEach(items, async (item) => {
      await Bun.sleep(item % 3);

      return item * 2;
    }),
  ).toEqual(items.map((item) => item * 2));
  expect(await runEach([], async (item) => item)).toEqual([]);
});

test("starts nothing more after a failure", async () => {
  const started: number[] = [];
  const items = Array.from({ length: 30 }, (_, index) => index);

  const work = runEach(items, async (item) => {
    started.push(item);
    await Bun.sleep(item === 0 ? 1 : 10);
    if (item === 0) throw new Error("The storage is full.");
  });

  expect(await work.catch(String)).toContain("The storage is full.");
  await Bun.sleep(30);
  expect(started).toHaveLength(8);
});
