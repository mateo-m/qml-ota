import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (...args: string[]) => {
  const { stdout, stderr } = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli.ts"), ...args]);

  return stdout.toString() + stderr.toString();
};

test("the command knows each option of its help", () => {
  const options = new Set(run().match(/--[\w-]+/g));

  expect(options.size).toBe(17);
  for (const option of options) expect(run(option, "a")).toStartWith("Usage:");
  expect(run("--typo", "a")).toContain("Unknown option '--typo'");
});

test("explains what a device gets, for a person and for a program", async () => {
  const folder = mkdtempSync(join(tmpdir(), "quilm-"));
  const source = join(folder, "source");
  const channel = join(folder, "clock");

  mkdirSync(source);
  writeFileSync(join(source, "Root.qml"), "Item {}");
  run(
    ...["publish", "--id", "org.example.clock", "--version", "1.0.1", "--entry", "Root.qml"],
    ...["--source", source, "--channel", channel],
  );

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async ({ url }) => {
      const file = Bun.file(join(folder, new URL(url).pathname));

      return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });
  // The server of this process must answer meanwhile.
  const explain = async (...args: string[]) => {
    const command = Bun.spawn(
      [
        ...["bun", join(import.meta.dir, "../src/cli.ts"), "explain", "--id", "org.example.clock"],
        ...["--address", `${server.url.origin}/clock/`, ...args],
      ],
      { stdout: "pipe" },
    );

    return { text: await new Response(command.stdout).text(), code: await command.exited };
  };

  try {
    const [update, signed, old, lost] = await Promise.all([
      explain("--version", "1.0.0", "--channel", channel, "ACDE3467"),
      explain("--version", "1.0.0", "--public-key", "a1".repeat(32)),
      explain("--version", "1.0.1", "--json"),
      explain("--version", "1.0.0", "--channel", source),
    ]);

    expect(update).toEqual({
      text: expect.stringMatching(/^This device gets version 1\.0\.1, because .*\n/) as string,
      code: 0,
    });
    expect(signed).toEqual({ text: expect.stringContaining("Problem not-signed: ") as string, code: 1 });
    expect(signed.text).toContain("  Next step: Publish the version again with the private key of the app.");
    expect(old.code).toBe(0);
    expect(JSON.parse(old.text)).toMatchObject({ gets: null, causes: [{ code: "not-newer" }] });
    expect(lost).toEqual({ text: "", code: 1 });
  } finally {
    await server.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
});

test.each([
  [["--key", "ota.pem"], "The dashboard has the channels. Leave out --channels and --key"],
  [["--channels", "channels.json"], "The dashboard has the channels. Leave out --channels and --key"],
  [["--dashboard", "http://ota.example.org"], "--dashboard must start with https://"],
  [["--dashboard", "https://ota.example.org/mcp"], "--dashboard must be an address without a path"],
])("an agent does not start for a dashboard with %p", (options, message) => {
  expect(run("mcp", "--dashboard", "https://ota.example.org", ...options)).toContain(message);
});
