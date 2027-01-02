import { expect, test } from "bun:test";

import { runEach } from "../src/queue.js";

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

test("starts nothing more after a failure, and waits for the others", async () => {
  const started: number[] = [];
  const done: number[] = [];
  const items = Array.from({ length: 30 }, (_, index) => index);

  const work = runEach(items, async (item) => {
    started.push(item);
    await Bun.sleep(item === 0 ? 1 : 10);
    if (item === 0) throw new Error("The storage is full.");
    done.push(item);
  });

  expect(await work.catch(String)).toContain("The storage is full.");
  expect(done).toHaveLength(7);
  await Bun.sleep(30);
  expect(started).toHaveLength(8);
});
