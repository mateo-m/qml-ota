import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp, listNeeds, readSecrets, readSettings } from "../src/build.js";

const folder = mkdtempSync(join(tmpdir(), "quilm-"));

const write = (content: string) => writeFileSync(join(folder, "quilm.json"), content);

afterAll(() => rmSync(folder, { recursive: true }));

test("a build asks for each setting that is missing", () => {
  expect(() => readSettings(join(folder, "empty"))).toThrow('Make it with the version of Qt: { "qt": "6.12.1" }');
  write("{}");
  expect(() => readSettings(folder)).toThrow('Add the version of Qt, such as "qt": "6.12.1"');
  write("{");
  expect(() => readSettings(folder)).toThrow("quilm.json is not valid JSON");
});

test.each([
  ['{ "qt": "5.15.2" }', "6.8.0 or later"],
  ['{ "qt": "6.7.3" }', "6.8.0 or later"],
  ['{ "qt": "6.12" }', "the full version of Qt"],
  ['{ "qt": "6.12.1", "modules": ["qtmultimedia\\nqt=6.5.0"] }', "the names of aqtinstall"],
  ['{ "qt": "6.12.1", "target": "--clean-first" }', "the name of a CMake target"],
  ['{ "qt": "6.12.1", "androidAbis": [] }', "androidAbis"],
  ['{ "qt": "6.12.1", "module": [] }', "module"],
])("a build refuses %s", (content, message) => {
  write(content);
  expect(() => readSettings(folder)).toThrow(message);
});

test("a workflow reads what it has to install", () => {
  write('{ "qt": "6.12.1", "modules": ["qtmultimedia", "qtcharts"], "androidAbis": ["arm64-v8a", "x86_64"] }');

  expect(listNeeds(folder, "linux")).toBe("qt=6.12.1\nmodules=qtmultimedia qtcharts\narchitectures=[]");
  expect(listNeeds(folder, "android")).toEndWith('architectures=["android_arm64_v8a","android_x86_64"]');
  expect(listNeeds(folder, "ios")).toMatch(/architectures=\["ios_simulator_(arm64|x86_64)"\]$/);

  write('{ "qt": "6.11.1" }');
  expect(listNeeds(folder, "ios")).toEndWith('architectures=["ios"]');
});

test("a build does not leave out the signature when only a part of the key is there", () => {
  const names = ["KEY", "PASSWORD"];

  expect(readSecrets(names, { KEY: "", PASSWORD: "" })).toBeNull();
  expect(readSecrets(names, { KEY: "a", PASSWORD: "b" })).toEqual({ KEY: "a", PASSWORD: "b" });
  expect(() => readSecrets(names, { KEY: "a", PASSWORD: "" })).toThrow("Missing: PASSWORD");
});

test("a build for another system says which computer it needs", () => {
  const [platform, host] = process.platform === "linux" ? (["ios", "a Mac"] as const) : (["linux", "Linux"] as const);

  expect(() => buildApp(folder, platform)).toThrow(`A build for ${platform} needs ${host}`);
});
