import { expect, test } from "bun:test";
import { join } from "node:path";

const run = (...args: string[]) => {
  const { stdout, stderr } = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args]);

  return stdout.toString() + stderr.toString();
};

test("the command knows each option of its help", () => {
  const options = new Set(run().match(/--[\w-]+/g));

  expect(options.size).toBe(11);
  for (const option of options) expect(run(option, "a")).toStartWith("Usage:");
  expect(run("--typo", "a")).toContain("Unknown option '--typo'");
});

test.each([
  [["--key", "ota.pem"], "The dashboard has the channels. Leave out --channels and --key"],
  [["--channels", "channels.json"], "The dashboard has the channels. Leave out --channels and --key"],
  [["--dashboard", "http://ota.example.org"], "--dashboard must start with https://"],
  [["--dashboard", "https://ota.example.org/mcp"], "--dashboard must be an address without a path"],
])("an agent does not start for a dashboard with %p", (options, message) => {
  expect(run("mcp", "--dashboard", "https://ota.example.org", ...options)).toContain(message);
});
