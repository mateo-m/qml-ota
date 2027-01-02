import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { withDeadline } from "../src/deadline.js";
import { createQueue } from "../src/queue.js";
import { shortenMinutes } from "./minutes.js";

beforeEach(() => {
  shortenMinutes(2000);
});

afterEach(() => mock.restore());

test.each([
  ["a question", 0, "The host did not answer within 1 minute. Try again."],
  ["a change", 1, "The host did not answer within 1 minute. The change can still be there"],
  ["a large change", 2 * 1024 * 1024, "The host did not answer within 5 minutes. The change can still be there"],
])("ends the wait for %s", async (_, changes, message) => {
  const never = withDeadline({ host: "The host", changes }, () => new Promise(() => undefined));

  expect(await never.catch(String)).toContain(message);
});

test("gives the answer and the error of the host", async () => {
  expect(await withDeadline({ host: "The host" }, async () => "answer")).toBe("answer");
  expect(await withDeadline({ host: "The host" }, () => Promise.reject(new Error("refused"))).catch(String)).toContain(
    "refused",
  );
  expect(
    await withDeadline({ host: "The host" }, () => {
      throw new Error("no credentials");
    }).catch(String),
  ).toContain("no credentials");
  // A late end of the time must not become an error that nobody handles.
  await Bun.sleep(60);
});

test.each([
  ["the time limit", () => (answer: () => Promise<Uint8Array>) => withDeadline({ host: "The host" }, answer)],
  ["the queue of a channel", createQueue],
])("keeps no answer in memory after the work (%s)", async (_, create) => {
  mock.restore();

  const runs = Array.from({ length: 20 }, create);
  const answers = await Promise.all(
    runs.map(async (run) => new WeakRef(await run(async () => new Uint8Array(1_000_000)))),
  );

  await Bun.sleep(0);
  Bun.gc(true);
  // The collector can miss one that is still on the stack.
  expect(answers.filter((answer) => answer.deref()).length).toBeLessThan(5);
  expect(runs).toHaveLength(20);
});
