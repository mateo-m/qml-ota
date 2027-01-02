import { expect, test } from "bun:test";
import { join } from "node:path";

import { findProblems } from "../lint/design.ts";
import { getLeft, spring } from "../web/spring.ts";

const TOKENS =
  ":root { --text: light-dark(oklch(22% 0.01 120), oklch(94% 0.01 110)); --size-small: 0.8125rem; --spring: linear(0, 1); }\n";

const check = (style: string, markup = "<p>Text</p>") =>
  findProblems({
    "web/app.css": TOKENS,
    "web/Part.svelte": `${markup}\n\n<style>\n  p {\n    ${style}\n  }\n</style>\n`,
  });

const wrong = {
  "a color": "color: #3b82f6;",
  "a color in a gradient": "background: linear-gradient(oklch(50% 0.1 20), transparent);",
  "a color with a name": "color: white;",
  "a size of text": "font-size: 15px;",
  "a weight": "font-weight: 700;",
  "a corner": "border-radius: 8px;",
  "a shadow": "box-shadow: 0 1px 4px var(--text);",
  "a layer": "z-index: 999;",
  "a space between two steps": "padding: 0.5rem 0.875rem;",
  "a side that is not logical": "margin-left: 1rem;",
  "a transition of everything": "transition: all 200ms ease;",
  "a slow start": "transition: opacity 200ms ease-in;",
  "a slow transition": "transition: opacity 120ms ease, scale 0.4s var(--text);",
  "a token that does not exist": "color: var(--txet);",
  "a hover on a phone": "&:hover { color: var(--text); }",
};

const right = {
  tokens: "color: var(--text); font-size: var(--size-small);",
  "a mix of tokens": "background: color-mix(in oklab, var(--text), transparent 20%);",
  "a color that depends on the code": "--hue: 20; color: oklch(50% 0.1 var(--hue));",
  "steps of space": "padding: 0.375rem 1.25rem; margin-block: -0.5rem; gap: calc(0.5rem + 1px);",
  "a part that slides in": "transition: translate 420ms var(--spring), opacity 200ms ease-in-out;",
  "a hover with a mouse": "@media (hover: hover) and (pointer: fine) { &:hover { color: var(--text); } }",
};

test.each(Object.entries(wrong))("the design refuses %s", (_, style) => {
  expect(check(style)).toHaveLength(1);
});

test.each(Object.entries(right))("the design accepts %s", (_, style) => {
  expect(check(style)).toEqual([]);
});

test("the design refuses a style attribute, which the browser blocks", () => {
  const [problem, ...others] = check("", '<p style="color: inherit">Text</p>');

  expect(problem).toStartWith("web/Part.svelte:1 ");
  expect(others).toEqual([]);
  expect(check("color: oklch(50% 0.1 var(--hue));", "<p style:--hue={20}>Text</p>")).toEqual([]);
});

test("the styles and the code move on the same spring", async () => {
  const styles = await Bun.file(join(import.meta.dir, "../web/app.css")).text();
  const points = /--spring: linear\(([^)]+)\)/.exec(styles)?.[1]?.split(",").map(Number) ?? [];

  expect(points.length).toBeGreaterThan(20);
  points.forEach((point, index) => expect(point).toBeCloseTo(spring(index / (points.length - 1)), 3));
});

test("a spring never goes past its place, and keeps the speed of a finger", () => {
  const places = Array.from({ length: 100 }, (_, index) => spring(index / 99));

  expect(places).toEqual(places.toSorted((one, other) => one - other));
  expect((getLeft(200, 900, 1e-6, 0.3) - 200) / 1e-6).toBeCloseTo(900, -1);
});
