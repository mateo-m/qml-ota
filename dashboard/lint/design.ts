import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type AST, parse, parseCss } from "svelte/compiler";

const TOKENS = "web/app.css";

/** A color is a token. Only a color that depends on a variable, such as the hue of an app, can stand in a part. */
const COLOR =
  /#[\da-f]{3,8}\b|\b(?:white|black|gr[ae]y|red|green|blue)\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?![^()]*var\()/i;

/** Small steps of 2 px, and steps of 4 px from 12 px on. */
const isStep = (rem: number) => Number.isInteger(rem / (rem > 0.75 ? 0.25 : 0.125));

const isOneOf =
  (...values: string[]) =>
  (value: string) =>
    values.includes(value);
const isFromToken = (name: string) => (value: string) => value.includes(`var(--${name}`);

type Rule = { property: RegExp; isRight: (value: string) => boolean; message: string };

const RULES: Rule[] = [
  {
    property: /./,
    isRight: (value) => !COLOR.test(value),
    message: `Use a color of ${TOKENS}, so that it is right in the light and in the dark theme.`,
  },
  {
    property: /^font-size$/,
    isRight: (value) => isFromToken("size")(value) || /^[\d.]+em$/.test(value),
    message: "Use a --size token.",
  },
  {
    property: /^font-weight$/,
    isRight: isOneOf("400", "500", "600", "inherit"),
    message: "Use 400, 500 or 600.",
  },
  {
    property: /^border-.*radius$/,
    isRight: (value) => isFromToken("radius")(value) || isOneOf("0", "50%", "inherit")(value),
    message: "Use a --radius token.",
  },
  {
    property: /^box-shadow$/,
    isRight: (value) => isFromToken("shadow")(value) || /^(none$|inset )/.test(value),
    message: "Use a --shadow token.",
  },
  {
    property: /^z-index$/,
    isRight: (value) => isFromToken("layer")(value) || isOneOf("1", "2")(value),
    message: "Use a --layer token, or 1 or 2 inside a part.",
  },
  {
    property: /^(gap|(row|column)-gap|(padding|margin).*)$/,
    isRight: (value) => [...value.matchAll(/([\d.]+)rem/g)].every(([, rem]) => isStep(Number(rem))),
    message: "Use steps of 0.125rem up to 0.75rem, and steps of 0.25rem after it.",
  },
  {
    property:
      /^(left|right|top|bottom|width|height|(min|max)-(width|height)|(margin|padding|border)-(left|right|top|bottom).*)$/,
    isRight: () => false,
    message: "Use the inline and block properties, which also fit languages from right to left.",
  },
  {
    property: /^(transition|animation)(-|$)/,
    isRight: (value) => !/\ball\b|\bease-in\b(?!-)|cubic-bezier/.test(value),
    message: "Name the properties, and use --spring for a movement or --ease-out for the rest.",
  },
  {
    property: /^transition(-duration)?$/,
    isRight: (value) =>
      value.split(/,(?![^(]*\))/).every((part) => {
        const [, time = "0", unit] = /([\d.]+)(m?s)\b/.exec(part) ?? [];

        return Number(time) * (unit === "s" ? 1000 : 1) <= (/--spring|allow-discrete/.test(part) ? 500 : 300);
      }),
    message: "Stay under 300 ms, or under 500 ms with --spring, which looks done much earlier.",
  },
];

type Declaration = { property: string; value: string; start: number; parents: string[] };

const getDeclarations = (nodes: readonly AST.CSS.Node[], source: string, parents: string[] = []): Declaration[] =>
  nodes.flatMap((node) => {
    if (node.type === "Declaration") return [{ ...node, parents }];
    if (node.type !== "Rule" && node.type !== "Atrule") return [];
    // A font has a range of weights.
    if (!node.block || (node.type === "Atrule" && node.name === "font-face")) return [];

    return getDeclarations(node.block.children, source, [...parents, source.slice(node.start, node.block.start)]);
  });

const readStyle = (file: string, source: string) =>
  getDeclarations(
    file.endsWith(".css") ? parseCss(source).children : (parse(source, { modern: true }).css?.children ?? []),
    source,
  );

const isToken = (file: string, { property, parents }: Declaration) =>
  file === TOKENS && property.startsWith("--") && parents[0]?.trim() === ":root";

/** Finds each value that is not a decision of the design. The names of the files start at the folder of the dashboard. */
export const findProblems = (files: Record<string, string>) => {
  const styles = Object.entries(files).map(([file, source]) => ({ file, source, style: readStyle(file, source) }));
  const names = new Set([
    ...styles.flatMap(({ style }) => style.map(({ property }) => property)),
    ...Object.values(files).flatMap((source) => [...source.matchAll(/style:(--[\w-]+)/g)].map(([, name]) => name)),
  ]);

  return styles.flatMap(({ file, source, style }) => {
    const report = (start: number, message: string) =>
      `${file}:${source.slice(0, start).split("\n").length} ${message}`;

    const values = style
      .filter((declaration) => !isToken(file, declaration))
      .flatMap(({ property, value, start }) =>
        RULES.filter((rule) => rule.property.test(property) && !rule.isRight(value)).map(({ message }) =>
          report(start, `${property}: ${value.replace(/\s+/g, " ")}. ${message}`),
        ),
      );

    const missing = style.flatMap(({ value, start }) =>
      [...value.matchAll(/var\((--(?!bits-)[\w-]+)\)/g)]
        .filter(([, name]) => !names.has(name ?? ""))
        .map(([, name]) => report(start, `${name} does not exist.`)),
    );

    const hovers = style
      .filter(({ parents }) => parents.some((parent) => parent.includes(":hover")))
      .filter(({ parents }) => !parents.some((parent) => parent.includes("(hover: hover) and (pointer: fine)")))
      .map(({ start }) => report(start, "Put :hover inside @media (hover: hover) and (pointer: fine)."));

    // The content security policy of the page blocks the attribute, and the browser only says so in its console.
    const attributes = [...source.matchAll(/\sstyle=["{]/g)].map(({ index }) =>
      report(index + 1, "Use a class, or style:--name for a value from the code."),
    );

    return [...values, ...missing, ...hovers, ...attributes];
  });
};

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const names = readdirSync(join(root, "web")).filter((name) => /\.(css|svelte)$/.test(name));
  const problems = findProblems(
    Object.fromEntries(names.map((name) => [`web/${name}`, readFileSync(join(root, "web", name), "utf8")])),
  );

  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
}
