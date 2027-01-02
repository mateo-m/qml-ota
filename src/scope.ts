import type { AnyNode } from "acorn";

type Bag = Readonly<Record<string, unknown>>;

const isNode = (value: unknown): value is AnyNode => typeof (value as AnyNode | null)?.type === "string";

const getChildren = (node: AnyNode, left: readonly string[] = []) =>
  Object.entries(node).flatMap(([key, value]) => (left.includes(key) ? [] : [value].flat().filter(isNode)));

const isFunction = ({ type }: AnyNode) => /Function/.test(type);

/** The names that a parameter or a declaration creates. */
const getNames = (pattern: AnyNode | null): string[] => {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "Property":
      return getNames(pattern.value);
    case "AssignmentPattern":
      return getNames(pattern.left);
    case "ObjectPattern":
    case "ArrayPattern":
    case "RestElement":
      return getChildren(pattern).flatMap(getNames);
    default:
      return [];
  }
};

const isDeclaration = (node: AnyNode) =>
  /^(?:FunctionDeclaration|ClassDeclaration|VariableDeclaration|Import.*)$/.test(node.type);

const getDeclared = (node: AnyNode): string[] => {
  if (node.type === "VariableDeclaration") return node.declarations.flatMap(({ id }) => getNames(id));
  if (node.type === "ImportDeclaration") return node.specifiers.map(({ local }) => local.name);
  if (node.type === "ExportNamedDeclaration") return node.declaration ? getDeclared(node.declaration) : [];

  return isDeclaration(node) ? getNames((node as { id: AnyNode | null }).id) : [];
};

/** The names of each `var` of a function, which counts from its first line. */
const getHoisted = (node: AnyNode): string[] => {
  const own = node.type === "VariableDeclaration" && node.kind === "var" ? getDeclared(node) : [];

  return [...own, ...getChildren(node).flatMap((child) => (isFunction(child) ? [] : getHoisted(child)))];
};

const getScope = (node: AnyNode): string[] => {
  const own = getChildren(node).flatMap(getDeclared);

  if (isFunction(node)) {
    const { id, params } = node as { id?: AnyNode | null; params: AnyNode[] };

    return [...own, ...getNames(id ?? null), ...params.flatMap(getNames), ...getHoisted(node)];
  }

  return node.type === "CatchClause" ? [...own, ...getNames(node.param ?? null)] : own;
};

// These names belong to an object or to a jump, and not to a variable.
const getFixedName = (node: AnyNode) => {
  if (/^(?:LabeledStatement|BreakStatement|ContinueStatement)$/.test(node.type)) return ["label"];
  if (/^(?:Export|Import).*Specifier$/.test(node.type)) return ["imported", "exported"];
  if ((node as unknown as Bag)["computed"] !== false) return [];

  return node.type === "MemberExpression" ? ["property"] : ["key"];
};

export type Visit = (
  node: AnyNode,
  parent: AnyNode | undefined,
  isLocal: (name: string) => boolean,
  isNested: boolean,
) => void;

/** Calls `visit` for each node. An `Identifier` is always the use of a variable there, or its declaration. `isNested` is true inside a function of `root`. */
export const walk = (root: AnyNode, visit: Visit) => {
  const go = (
    node: AnyNode,
    parent: AnyNode | undefined,
    scopes: readonly ReadonlySet<string>[],
    isNested: boolean,
  ) => {
    const names = parent ? getScope(node) : [...getScope(node), ...getDeclared(node), ...getHoisted(node)];
    const inner = names.length > 0 ? [...scopes, new Set(names)] : scopes;

    visit(node, parent, (name) => inner.some((scope) => scope.has(name)), isNested);
    for (const child of getChildren(node, getFixedName(node))) go(child, node, inner, isNested || isFunction(node));
  };

  go(root, undefined, [], false);
};
