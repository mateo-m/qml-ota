import { expect, test } from "bun:test";
import { join } from "node:path";

const run = (...args: string[]) => {
  const { stdout, stderr } = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args]);

  return stdout.toString() + stderr.toString();
};

test("the command knows each option of its help", () => {
  const options = new Set(run().match(/--[\w-]+/g));

  expect(options.size).toBe(10);
  for (const option of options) expect(run(option, "a")).toStartWith("Usage:");
  expect(run("--typo", "a")).toContain("Unknown option '--typo'");
});
