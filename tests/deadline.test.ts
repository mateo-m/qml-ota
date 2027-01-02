import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";

import { withDeadline } from "../src/deadline.js";

const timeout = AbortSignal.timeout.bind(AbortSignal);

beforeEach(() => {
  spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms / 2000));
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
