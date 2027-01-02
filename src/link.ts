import { posix } from "node:path";

import { type AnyNode, type Token, tokTypes } from "acorn";

import {
  type Import,
  type Qml,
  type QmlObject,
  type Script,
  type Value,
  findLine,
  isTypeName,
  readQml,
  readScript,
} from "./read.js";
import { walk } from "./scope.js";

export type AppFile = { readonly path: string; readonly bytes: Uint8Array };

/**
 * A file of a signed update. Its text goes after `data:` in the address of the file.
 * Between two `LINK` characters, the text has the position of an earlier file, `ota` or a slash. `qml/signed/format.mjs` reads them.
 */
export type LinkedFile = { readonly name: string; readonly text: string };

export type LinkedApp = {
  /** The last one is the entry. */
  readonly files: readonly LinkedFile[];
  /** The files that the entry does not use, and that cannot be in a signed update. */
  readonly leftOut: readonly { readonly path: string; readonly reason: string }[];
  /** The places where the signed update can do something else than the same update without a signature. */
  readonly warnings: readonly string[];
};

type Edit = { readonly start: number; readonly end: number; readonly text: string };

type FolderImport = Import & { readonly target: string };

/** A line of a `qmldir` that names a file of the update. */
type FolderType = {
  readonly name: string;
  readonly target: string;
  readonly version: string | undefined;
  /** The line without its last word, which is the name of the file. */
  readonly words: readonly string[];
};

const LINK = "\u0001";

const LINKS = new RegExp(`${LINK}(\\d+)${LINK}`, "g");

const LAUNCHER = `${LINK}ota${LINK}`;

// Qt looks for the folder of a file after the last slash of its address. Only this one stays a slash there.
const SLASH = `${LINK}/${LINK}`;

/** The name of `qml/signed/files.mjs` in the linked files. */
const SHARED = "OtaFiles";

/** Starts the name of a linked file with one type of a folder. */
const FOLDER = "qmldir: ";

const CODE = /\.(?:qml|m?js)$/;

const SCRIPT = /\.m?js$/;

const SCHEME = /^[a-z][a-z0-9+.-]+:/i;

// The address properties in the type descriptions (`plugins.qmltypes`) of Qt 5.15 and Qt 6.12 that can name one file.
const QT_ADDRESSES =
  /^(?:source|iconSource|imageSource|colorTable|opacityTable|sizeTable|noiseSource|nmeaSource|keyframeSource|url)$/;

const readLink = (link: string) => Number(link.replaceAll(LINK, ""));

const WORDS = /[\p{ID_Continue}$][\p{ID_Continue}$\\]/u;

const OPERATORS = /[-+*/%=<>!&|^~?.]{2}|\d\./;

const needsSpace = (before: string, after: string) => {
  const around = before.slice(-1) + after.slice(0, 1);

  return WORDS.test(around) || OPERATORS.test(around);
};

const applyEdits = (text: string, edits: readonly Edit[], from: number) => {
  let result = "";
  let position = from;
  let isCut = false;

  const add = (part: string) => {
    if (part === "") return;
    result += isCut && needsSpace(result, part) ? ` ${part}` : part;
    isCut = false;
  };

  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (edit.start < position) continue;
    add(text.slice(position, edit.start));
    isCut ||= edit.end > edit.start;
    add(edit.text);
    position = edit.end;
  }

  add(text.slice(position));

  return result;
};

/** Removes the comments and the space that the code does not need. Each address holds the files below it, so every character counts many times. */
const findSpace = (text: string, tokens: readonly Token[]): Edit[] =>
  [...tokens, undefined].flatMap((token, index) => {
    const before = tokens[index - 1];

    if (!before || before.end === token?.start || token?.type === tokTypes.eof) return [];
    if (!token) return [{ start: before.end, end: text.length, text: "" }];

    const isLineEnd =
      /[\n\r\u2028\u2029]/.test(text.slice(before.end, token.start)) &&
      !/[{([,;:]/.test(text.slice(before.end - 1, before.end)) &&
      !/[)\]},;:]/.test(text[token.start] ?? "");

    return [{ start: before.end, end: token.start, text: isLineEnd ? "\n" : "" }];
  });

const joinFolder = (path: string) => (posix.dirname(path) === "." ? "" : `${posix.dirname(path)}/`);

const isQt = (node: AnyNode, name: string, isLocal: (name: string) => boolean) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  node.object.type === "Identifier" &&
  node.object.name === "Qt" &&
  (node.property as { name?: string }).name === name &&
  !isLocal("Qt");

const readText = (node: AnyNode) => {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;

  return node.type === "TemplateLiteral" && node.quasis.length === 1
    ? (node.quasis[0]?.value.cooked ?? undefined)
    : undefined;
};

/** The name in `object.name` or `object["name"]`. */
const readMember = (node: AnyNode) => {
  if (node.type !== "MemberExpression") return undefined;
  if (node.computed) return readText(node.property);

  return node.property.type === "Identifier" ? node.property.name : undefined;
};

const readPath = (node: AnyNode): string[] => {
  const inner = node.type === "ExpressionStatement" ? node.expression : node;

  if (inner.type === "Identifier") return [inner.name];
  if (inner.type !== "MemberExpression") return [];

  return [...readPath(inner.object), readMember(inner) ?? ""];
};

/** The expressions that can be the result of a binding. In a block, the last statement gives a result as `return` does. */
const findResults = (node: AnyNode): AnyNode[] => {
  if (/Expression$|^(?:Literal|TemplateLiteral|Identifier)$/.test(node.type)) return [node];

  const results: AnyNode[] = [];

  walk(node, (inner, _parent, _isLocal, isNested) => {
    if (isNested) return;
    if (inner.type === "ExpressionStatement") results.push(inner.expression);
    if (inner.type === "ReturnStatement" && inner.argument) results.push(inner.argument);
  });

  return results;
};

/** The texts that an expression can give as they are. */
const findTexts = (node: AnyNode): { readonly start: number; readonly text: string }[] => {
  if (node.type === "ConditionalExpression") return [node.consequent, node.alternate].flatMap(findTexts);
  if (node.type === "LogicalExpression") return [node.left, node.right].flatMap(findTexts);

  const text = readText(node);

  return text === undefined ? [] : [{ start: node.start, text }];
};

export const getObjects = (object: QmlObject): QmlObject[] => [
  object,
  ...object.members.flatMap((member) => {
    if ("object" in member) return getObjects(member.object);

    return "value" in member && member.value && "objects" in member.value
      ? member.value.objects.flatMap(getObjects)
      : [];
  }),
];

const getNode = (value: Value | undefined) => (value && "node" in value ? value.node : undefined);

/** The object with this `id`. The objects around `object` come first, because two components can use the same `id`. */
const findById = (root: QmlObject, object: QmlObject, id: string) =>
  getObjects(root)
    .filter((around) => around.start <= object.start && around.end >= object.end)
    .reverse()
    .flatMap(getObjects)
    .find(({ members }) =>
      members.some(
        (member) =>
          member.kind === "binding" &&
          member.path.join(".") === "id" &&
          readPath(getNode(member.value) as AnyNode)[0] === id,
      ),
    );

/** The two numbers of a version. A line without a version comes before all others. */
const readVersion = (text = "-1.0") => text.split(".").map(Number) as [number, number?];

/** What a file uses, and what changes in it. */
class Draft {
  readonly path: string;
  readonly text: string;
  readonly #starts: Edit[] = [];
  readonly #ends: Edit[] = [];
  /** The parts whose texts need no warning. */
  readonly #known: { readonly start: number; readonly end: number }[] = [];
  readonly uses: { readonly name: string; readonly start: number; readonly end: number; readonly isShort: boolean }[] =
    [];

  usesShared = false;

  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
  }

  get edits() {
    // At one position, the end of a part comes before the start of the next one.
    return [...this.#ends, ...this.#starts];
  }

  replace(start: number, end: number, text: string) {
    this.#starts.push({ start, end, text });
  }

  /** The part inside has its edits between these two. */
  wrap({ start, end }: { readonly start: number; readonly end: number }, before: string, after: string) {
    this.#starts.push({ start, end: start, text: before });
    this.#ends.unshift({ start: end, end, text: after });
  }

  know({ start, end }: { readonly start: number; readonly end: number }) {
    this.#known.push({ start, end });
  }

  knows(position: number) {
    return this.#known.some(({ start, end }) => start <= position && position < end);
  }

  locate(position: number) {
    return `${this.path}, line ${findLine(this.text, position)}`;
  }

  fail(position: number, reason: string): never {
    throw new Error(`${this.locate(position)}: ${reason}`);
  }
}

class Linker {
  readonly #contents: ReadonlyMap<string, Uint8Array>;
  readonly #entry: string;
  /** The names of the properties that hold an address in some type of Qt or of the app. */
  readonly #addressNames = new Set<string>();
  /** The names of the properties of the app that hold something else. */
  readonly #otherNames = new Set<string>();
  #hasOwnSetSource = false;
  readonly #texts = new Map<string, string>();
  readonly #qml = new Map<string, Qml>();
  readonly #scripts = new Map<string, Script>();
  readonly #linked: LinkedFile[] = [];
  readonly #links = new Map<string, string>();
  readonly #open: string[] = [];
  /** The scripts with one copy for the whole app. */
  readonly #libraries = new Set<string>();
  readonly #warnings = new Set<string>();

  constructor(files: readonly AppFile[], entry: string) {
    this.#contents = new Map(files.map(({ path, bytes }) => [path, bytes]));
    this.#entry = entry;
  }

  link(): LinkedApp {
    const leftOut: { path: string; reason: string }[] = [];
    const paths = [...this.#contents.keys()].filter((path) => path !== this.#entry);

    for (const path of this.#contents.keys()) if (path.endsWith(".qml")) this.#readProperties(path);

    for (const path of paths) {
      if (CODE.test(path) || posix.basename(path) === "qmldir") continue;

      const bytes = this.#contents.get(path) as Uint8Array;

      // Since Qt 6.10, an XMLHttpRequest reads an address without a type as US-ASCII.
      this.#linked.push({ name: path, text: `;charset=utf-8;base64,${Buffer.from(bytes).toString("base64")}` });
    }

    for (const path of paths) {
      if (!CODE.test(path)) continue;

      try {
        if (SCRIPT.test(path)) this.#linkScript(path);
        else this.#linkQml(path);
      } catch (error) {
        this.#open.length = 0;
        leftOut.push({ path, reason: (error as Error).message });
      }
    }

    // The entry has the libraries of all the other files.
    const last = readLink(this.#linkQml(this.#entry));
    const named = this.#linked.flatMap(({ name }, position) => (this.#contents.has(name) ? [position] : []));
    const order = [...this.#findLinked(named)].filter((position) => position !== last).sort((a, b) => a - b);
    const positions = new Map([...order, last].map((position, index) => [position, index]));

    return {
      files: [...positions.keys()].map((position) => {
        const { name, text } = this.#linked[position] as LinkedFile;

        return { name, text: text.replace(LINKS, (_, next) => `${LINK}${positions.get(Number(next))}${LINK}`) };
      }),
      leftOut,
      warnings: [...this.#warnings],
    };
  }

  /** These positions, and every position that their texts name. */
  #findLinked(positions: readonly number[]) {
    const found = new Set<number>();
    const waiting = [...positions];

    for (let position = waiting.pop(); position !== undefined; position = waiting.pop()) {
      if (found.has(position)) continue;
      found.add(position);
      waiting.push(...[...(this.#linked[position] as LinkedFile).text.matchAll(LINKS)].map(([, next]) => Number(next)));
    }

    return found;
  }

  #readText(path: string) {
    const known = this.#texts.get(path);

    if (known !== undefined) return known;

    let text: string;

    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(this.#contents.get(path));
    } catch {
      throw new Error(`${path} is not UTF-8 text`);
    }

    if (text.includes(LINK)) throw new Error(`${path} has the control character U+0001, which a signed update uses`);
    this.#texts.set(path, text);

    return text;
  }

  #readCode<T extends Qml | Script>(path: string, known: Map<string, T>, read: (path: string, text: string) => T) {
    const code = known.get(path) ?? read(path, this.#readText(path));
    const taken = code.tokens.find(
      ({ type, start, end }) => type === tokTypes.name && this.#readText(path).slice(start, end) === SHARED,
    );

    if (taken)
      new Draft(path, this.#readText(path)).fail(taken.start, `a signed update uses the name ${SHARED} itself`);
    known.set(path, code);

    return code;
  }

  #readQml(path: string) {
    return this.#readCode(path, this.#qml, readQml);
  }

  #readScript(path: string) {
    return this.#readCode(path, this.#scripts, readScript);
  }

  /** Learns the names of the properties that a file declares. */
  #readProperties(path: string) {
    let objects: readonly QmlObject[];

    try {
      objects = getObjects(this.#readQml(path).root);
    } catch {
      // The link of this file gives the same error.
      return;
    }

    for (const object of objects) {
      for (const member of object.members) {
        if (member.kind === "function" && (member.node as { id?: { name: string } }).id?.name === "setSource")
          this.#hasOwnSetSource = true;
        if (member.kind !== "property") continue;

        try {
          (this.#isAddress(path, object, [member.name]) ? this.#addressNames : this.#otherNames).add(member.name);
        } catch {
          // An alias can go through a file with an error. The link of that file gives it.
        }
      }
    }
  }

  #add(name: string, create: () => string) {
    const known = this.#links.get(name);

    if (known) return known;

    if (this.#open.includes(name)) {
      const names = [...this.#open.slice(this.#open.indexOf(name)), name].filter((path) => this.#contents.has(path));

      throw new Error(`A signed update cannot have files that use each other: ${names.join(", ")}`);
    }

    this.#open.push(name);

    const text = `,${create()}`;
    const added = `${LINK}${this.#linked.push({ name, text }) - 1}${LINK}`;

    this.#open.pop();
    this.#links.set(name, added);

    return added;
  }

  /** The path that an import names. It is undefined for an address in the installed package. */
  #findTarget(draft: Draft, start: number, address: string) {
    if (/^(?:file|qrc):/i.test(address)) return undefined;
    if (SCHEME.test(address) || address.startsWith("/")) draft.fail(start, `a signed update cannot import ${address}`);

    const target = posix.join(posix.dirname(draft.path), address).replace(/\/$/, "");
    const file = SCRIPT.test(target) ? target : posix.join(target, "qmldir");

    if (!this.#contents.has(file)) draft.fail(start, `${file} is not in the update`);

    return target;
  }

  /** The imports of files of the update. */
  #findImports(draft: Draft, imports: readonly Import[]): FolderImport[] {
    return imports.flatMap((line) => {
      const target = line.address === undefined ? undefined : this.#findTarget(draft, line.start, line.address);

      if (target === undefined) return [];
      if (SCRIPT.test(target) && !line.qualifier) draft.fail(line.start, `the import of ${target} has no name`);

      return [{ ...line, target }];
    });
  }

  /** The imports that the `qmldir` of a folder gives to each file that imports the folder, in Qt 6. */
  #writeModules(folder: string, qualifier?: string) {
    const path = posix.join(folder, "qmldir");
    const lines = this.#contents.has(path)
      ? this.#readText(path).matchAll(/^[ \t]*import[ \t]+([\w.]+)(?:[ \t]+(\d[\d.]*))?/gm)
      : [];

    return Array.from(
      lines,
      ([, name, version]) => `import ${name}${version ? ` ${version}` : ""}${qualifier ? ` as ${qualifier}` : ""}\n`,
    ).join("");
  }

  /**
   * The types of a folder for this version. Qt takes the newest one that fits, and the last of two equal ones.
   * With a qualifier, it also finds the `unlisted` names by their files.
   */
  #readFolder(folder: string, version?: string, unlisted: readonly string[] = []): FolderType[] {
    const path = posix.join(folder, "qmldir");

    if (!this.#contents.has(path)) return [];

    const found = new Map<string, FolderType>();

    for (const line of this.#readText(path).split(/\r?\n/)) {
      const words = line.replace(/#.*$/, "").trim().split(/\s+/);
      const name = /^(?:singleton|internal)$/.test(words[0] ?? "") ? words[1] : words[0];
      const target = posix.join(folder, words.at(-1) ?? "");

      if (!name || words.length < 2 || !CODE.test(target) || !this.#contents.has(target)) continue;

      const type = { name, target, version: words.find((word) => /^\d+\.\d+$/.test(word)), words: words.slice(0, -1) };
      const [major, minor = 0] = readVersion(type.version);
      const [wantedMajor, wantedMinor = Infinity] = readVersion(version);
      const [lastMajor, lastMinor = 0] = readVersion(found.get(name)?.version);

      if (version !== undefined && (major !== wantedMajor || minor > wantedMinor)) continue;
      if (major > lastMajor || (major === lastMajor && minor >= lastMinor)) found.set(name, type);
    }

    for (const name of unlisted) {
      const target = posix.join(folder, `${name}.qml`);

      if (!found.has(name) && this.#contents.has(target))
        found.set(name, { name, target, version: undefined, words: [name] });
    }

    return [...found.values()];
  }

  /** The object that a type of the app starts from. It is undefined for a type of a module. */
  #findType(path: string, name: string): { readonly path: string; readonly object: QmlObject } | undefined {
    const { root, imports } = this.#readQml(path);
    const inline = getObjects(root).find((object) => object.name !== "" && object.name === name);

    if (inline) return { path, object: inline };

    const [last = "", qualifier] = name.split(".").reverse();
    const folders = this.#findImports(new Draft(path, this.#readText(path)), imports)
      .filter((line) => line.qualifier === qualifier && !SCRIPT.test(line.target))
      .map(({ target, version }) => this.#readFolder(target, version, qualifier ? [last] : []))
      .reverse();
    const own = qualifier ? [] : [this.#readFolder(posix.dirname(path))];
    const found = [...folders, ...own]
      .flat()
      .find((type) => type.name === last && type.target.endsWith(".qml") && type.target !== path);

    return found && { path: found.target, object: this.#readQml(found.target).root };
  }

  /** Whether a property of an object holds an address. `names` has more than one name for a property such as `icon.source`. */
  #isAddress(path: string, object: QmlObject, names: readonly string[], depth = 0): boolean {
    const [name, ...rest] = names;

    // Two types that start from each other have no end. The link of their files gives the error.
    if (name === undefined || depth > 50) return false;

    const own = object.members.find((member) => member.kind === "property" && member.name === name);

    if (own?.kind === "property" && own.type === "alias") {
      const [id = "", ...target] = readPath(getNode(own.value) as AnyNode);
      const found = findById(this.#readQml(path).root, object, id);

      return found !== undefined && this.#isAddress(path, found, [...target, ...rest], depth + 1);
    }

    if (own?.kind === "property" && rest.length === 0) return own.type === "url";

    const base = this.#findType(path, own?.kind === "property" ? own.type : object.type);

    if (base) return this.#isAddress(base.path, base.object, own ? rest : names, depth + 1);

    return QT_ADDRESSES.test(names.at(-1) ?? "");
  }

  /** The same for the target of a `PropertyChanges`. */
  #isTargetAddress(draft: Draft, root: QmlObject, object: QmlObject, names: readonly string[], start: number) {
    const target = object.members.find((member) => member.kind === "binding" && member.path.join(".") === "target");
    const id = target?.kind === "binding" ? getNode(target.value) : undefined;
    const found = id && readPath(id).length === 1 ? findById(root, object, `${readPath(id)[0]}`) : undefined;

    if (found) return this.#isAddress(draft.path, found, names);

    const name = names.at(-1) ?? "";

    if (!QT_ADDRESSES.test(name) && !this.#addressNames.has(name)) return false;
    if (this.#otherNames.has(name))
      this.#warn(
        draft,
        start,
        `"${name}" is an address in one type and not in another. Write the id of the object in "target"`,
      );

    return true;
  }

  #warn(draft: Draft, position: number, reason: string) {
    this.#warnings.add(`${draft.locate(position)}: ${reason}`);
  }

  /** Gives each relative address in the code to the launcher, and finds the types that the code uses. */
  #editCode(draft: Draft, root: AnyNode, tokens: readonly Token[]) {
    const folder = JSON.stringify(joinFolder(draft.path));
    const texts: { readonly node: AnyNode; readonly text: string }[] = [];
    const bindings = new Set<AnyNode>();

    const findToken = (position: number) => tokens.findIndex(({ start }) => start >= position);

    walk(root, (node, parent, isLocal) => {
      const text = readText(node);

      if (
        text !== undefined &&
        !/^(?:BinaryExpression|SwitchCase|ImportDeclaration|Export(?:All|Named)Declaration)$/.test(parent?.type ?? "")
      )
        texts.push({ node, text });

      if (node.type === "Identifier" && isTypeName(node.name) && !isLocal(node.name)) {
        const isShort = parent?.type === "Property" && parent.shorthand;
        const member =
          parent?.type === "MemberExpression" && parent.object === node && parent.start === node.start
            ? readMember(parent)
            : undefined;

        draft.uses.push({ name: node.name, start: node.start, end: node.end, isShort });
        if (parent && member)
          draft.uses.push({ name: `${node.name}.${member}`, start: node.start, end: parent.end, isShort });
      }

      if (isQt(node, "include", isLocal)) draft.fail(node.start, "a signed update cannot use Qt.include()");

      if (isQt(node, "resolvedUrl", isLocal)) {
        const argument = parent?.type === "CallExpression" && parent.callee === node ? parent.arguments[0] : undefined;
        const address = argument && readText(argument);

        draft.replace(node.start, node.end, `${SHARED}.from(${folder})`);
        draft.usesShared = true;
        if (argument) draft.know(argument);

        if (
          argument &&
          address !== undefined &&
          !SCHEME.test(address) &&
          !address.startsWith("/") &&
          !this.#isFile(draft, address)
        ) {
          this.#warn(
            draft,
            argument.start,
            `${JSON.stringify(address)} is not a file of the update. Write the whole address in Qt.resolvedUrl()`,
          );
        }
      }

      if (isQt(node, "binding", isLocal) && !bindings.has(node) && draft.knows(node.start)) {
        this.#warn(
          draft,
          node.start,
          "a signed update finds no address in this Qt.binding(). Write it directly after the =",
        );
      }

      if (node.type === "CallExpression") {
        const [first] = node.arguments;
        const isSetSource = readMember(node.callee) === "setSource";

        if (isSetSource && this.#hasOwnSetSource) {
          this.#warn(
            draft,
            node.start,
            "a function of the app has the name setSource, as the one of a Loader. Give it another name",
          );
        } else if (
          first &&
          first.type !== "SpreadElement" &&
          (isSetSource || isQt(node.callee, "createComponent", isLocal))
        ) {
          this.#wrap(draft, first);
        }
      }

      if (node.type !== "AssignmentExpression" || node.operator !== "=" || node.left.type !== "MemberExpression")
        return;

      const name = readMember(node.left);

      if (!name || (!QT_ADDRESSES.test(name) && !this.#addressNames.has(name))) return;

      const { left, right } = node;
      const dot = tokens[findToken(left.property.start) - 1] as Token;
      const equals = tokens.slice(findToken(left.end)).find(({ type }) => type === tokTypes.eq) as Token;
      const isBinding =
        right.type === "CallExpression" && right.arguments.length === 1 && isQt(right.callee, "binding", isLocal);

      draft.wrap(node, `${SHARED}.set(${folder},`, `,(o,v)=>{o.${name}=${isBinding ? "Qt.binding(v)" : "v"}})`);
      draft.replace(dot.start, equals.end, `,"${name}",`);
      draft.know(right);
      draft.usesShared = true;

      if (!isBinding) return;
      bindings.add(right.callee);
      draft.replace(right.callee.start, right.callee.end, "");
    });

    return () => {
      for (const { node, text } of texts) {
        if (draft.knows(node.start) || !this.#isFile(draft, text)) continue;

        const address = JSON.stringify(text);

        this.#warn(
          draft,
          node.start,
          `${address} names a file. If it does not go to an address property such as "source", write Qt.resolvedUrl(${address})`,
        );
      }
    };
  }

  #isFile(draft: Draft, address: string) {
    return this.#contents.has(posix.join(posix.dirname(draft.path), address.replace(/[?#].*$/, "")));
  }

  #wrap(draft: Draft, node: AnyNode) {
    const isList = node.type === "SequenceExpression";

    for (const { start, text } of findTexts(node)) {
      if (text === "" || /^[/#?]|\/$/.test(text) || SCHEME.test(text) || this.#isFile(draft, text)) continue;
      this.#warn(
        draft,
        start,
        `${JSON.stringify(text)} is not a file of the update. Write its path from the folder of this file in Qt.resolvedUrl()`,
      );
    }

    draft.wrap(
      node,
      `${SHARED}.resolve(${JSON.stringify(joinFolder(draft.path))},${isList ? "(" : ""}`,
      isList ? "))" : ")",
    );
    draft.know(node);
    draft.usesShared = true;
  }

  #linkScript(path: string): string {
    return this.#add(path, () => {
      const { tokens, program, imports, start, isLibrary } = this.#readScript(path);
      const text = this.#readText(path);
      const draft = new Draft(path, text);
      const header = this.#findImports(draft, imports).map(
        ({ target, qualifier }) => `.import "${this.#linkScript(target)}" as ${qualifier}\n`,
      );
      const kept = imports.filter(({ address }) => address === undefined || /^(?:file|qrc):/i.test(address));

      this.#editCode(draft, program, tokens)();

      walk(program, (node) => {
        const from =
          "source" in node && node.source && typeof node.source === "object" ? (node.source as AnyNode) : undefined;
        const target = from && this.#findTarget(draft, from.start, readText(from) ?? "");

        if (from && target) draft.replace(from.start, from.end, `"${this.#linkScript(target)}"`);
      });

      header.push(...kept.map((line) => `${text.slice(line.start, line.end)}\n`));

      // A script without imports of its own sees the names of the QML file that imports it.
      if (draft.usesShared && path.endsWith(".mjs")) header.push(`import * as ${SHARED} from "${LAUNCHER}";\n`);
      else if (draft.usesShared && (isLibrary || imports.length > 0))
        header.push(`.import "${LAUNCHER}" as ${SHARED}\n`);
      if (isLibrary && !path.endsWith(".mjs")) header.unshift(".pragma library\n");

      const first = tokens[0]?.start ?? start;
      const code = applyEdits(text, [...draft.edits, ...findSpace(text, tokens)], first);

      return `${header.join("")}${code}\n//${path}`;
    });
  }

  /** Gives the address properties of the QML objects to the launcher. */
  #editObjects(draft: Draft, { root, tokens }: Qml) {
    const warn: (() => void)[] = [];

    for (const object of getObjects(root)) {
      const isChange = /(?:^|\.)PropertyChanges$/.test(object.type);
      const isElement = /(?:^|\.)ListElement$/.test(object.type);

      // A ListElement keeps its texts as they are. The code that reads them gives them to an address property.
      if (isElement) draft.know(object);

      for (const member of object.members) {
        if (member.kind === "function") warn.push(this.#editCode(draft, member.node, tokens));
        if (member.kind !== "binding" && member.kind !== "property") continue;

        const node = getNode(member.value);

        if (!node || (member.kind === "property" && member.type === "alias")) continue;

        const names = member.kind === "property" ? [member.name] : member.path;
        const owner = this.#findOwner(root, object, names);
        const isOwn = !isChange || /^(?:target|explicit|restoreEntryValues)$/.test(names.join("."));

        const isAddress = isOwn
          ? this.#isAddress(draft.path, owner.object, owner.names)
          : this.#isTargetAddress(draft, root, object, names, node.start);

        if (isAddress && !isElement) {
          for (const result of findResults(node)) this.#wrap(draft, result);
        }

        warn.push(this.#editCode(draft, node, tokens));
      }
    }

    for (const show of warn) show();
  }

  /** The object around a group such as `icon { source: "a.png" }`, and the whole name of the property in it. */
  #findOwner(
    root: QmlObject,
    object: QmlObject,
    names: readonly string[],
  ): { object: QmlObject; names: readonly string[] } {
    if (object.type !== "") return { object, names };

    for (const around of getObjects(root)) {
      const group = around.members.find((member) => member.kind === "group" && member.object === object);

      if (group?.kind === "group") return this.#findOwner(root, around, [...group.path, ...names]);
    }

    return { object, names };
  }

  #linkQml(path: string): string {
    return this.#add(path, () => {
      const qml = this.#readQml(path);
      const text = this.#readText(path);
      const draft = new Draft(path, text);
      const imports = this.#findImports(draft, qml.imports);

      this.#checkTypes(draft, qml);
      this.#editObjects(draft, qml);

      // A script without imports of its own sees the names of the QML file that imports it.
      const guests = imports
        .filter(({ target }) => SCRIPT.test(target))
        .map(({ target }) => ({ target, script: this.#readScript(target) }))
        .filter(({ script }) => !script.isLibrary && script.imports.length === 0);
      const guestUses = guests.flatMap(({ target, script }) => {
        const guest = new Draft(target, this.#readText(target));

        this.#editCode(guest, script.program, script.tokens);

        return guest.uses.map(({ name }) => name);
      });
      const types = qml.types.flatMap(({ name }) =>
        name.split(".").map((_, index, names) => names.slice(0, index + 1).join(".")),
      );
      const used = new Set([...types, ...guestUses, ...draft.uses.map(({ name }) => name)]);

      const findNames = (qualifier?: string) =>
        [...used].flatMap((name) =>
          qualifier && name.startsWith(`${qualifier}.`) ? [name.split(".")[1] as string] : [],
        );

      /** Reads a library from the shared script. A copy of its text in each file that uses it makes a large update. */
      const shareLibrary = (target: string, name: string) => {
        if (!this.#readScript(target).isLibrary) return false;
        this.#linkScript(target);
        this.#libraries.add(target);

        for (const use of draft.uses) {
          if (use.name !== name) continue;
          draft.replace(
            use.start,
            use.end,
            `${use.isShort ? `${name}:` : ""}${SHARED}.scripts[${JSON.stringify(target)}]`,
          );
          draft.usesShared = true;
        }

        return !guestUses.includes(name);
      };

      /** The lines of a `qmldir` with the types of this folder that the file uses. */
      const linkFolder = (types: readonly FolderType[], qualifier?: string) =>
        types.flatMap(({ name, target, words }) => {
          const fullName = qualifier ? `${qualifier}.${name}` : name;

          // A file that names its own type means the type of a module.
          if (!used.has(fullName) || target === path) return [];
          if (!SCRIPT.test(target)) return [[...words, this.#linkQml(target)].join(" ")];

          return shareLibrary(target, fullName) ? [] : [[...words, this.#linkScript(target)].join(" ")];
        });

      const ownFolder = posix.dirname(path);
      const ownTypes = linkFolder(this.#readFolder(ownFolder));

      for (const { target, version, qualifier, start, end } of imports) {
        const isShared = SCRIPT.test(target) && shareLibrary(target, qualifier as string);
        const addresses = isShared
          ? []
          : SCRIPT.test(target)
            ? [this.#linkScript(target)]
            : linkFolder(this.#readFolder(target, version, findNames(qualifier)), qualifier).map((line) =>
                this.#add(`${FOLDER}${line.replaceAll(LINK, "")}`, () => `${line}\n#`),
              );

        const modules = SCRIPT.test(target) ? "" : this.#writeModules(target, qualifier);

        draft.replace(
          start,
          end,
          modules + addresses.map((address) => `import "${address}"${qualifier ? ` as ${qualifier}` : ""}\n`).join(""),
        );
      }

      const header = [
        path === this.#entry ? `import "${this.#linkLibraries()}" as ${SHARED}Libraries\n` : "",
        draft.usesShared || guests.length > 0 ? `import "${LAUNCHER}" as ${SHARED}\n` : "",
        this.#writeModules(ownFolder),
      ].join("");
      const code = applyEdits(
        text,
        [{ start: qml.start, end: qml.start, text: header }, ...draft.edits, ...findSpace(text, qml.tokens)],
        qml.tokens[0]?.start ?? 0,
      );

      this.#checkInline(draft, qml);

      // Qt reads the text up to the last slash of the address also as the qmldir of the folder of this file. QML sees a comment there.
      const comment = ownTypes.length > 0 ? `/* x\n${ownTypes.join("\n")}\n#${SLASH}*/` : "";

      // Qt prints the address before the line of an error, so the name of the file comes last.
      return `${comment}${code}//${path}`;
    });
  }

  #checkTypes(draft: Draft, { types, imports }: Qml) {
    for (const { name, start } of types) {
      const [first = "", second] = name.split(".");

      if (/(?:^|\.)WorkerScript$/.test(name)) {
        draft.fail(start, "a signed update cannot have a WorkerScript, because its file must be on the device");
      }

      if (second && isTypeName(first) && !imports.some(({ qualifier }) => qualifier === first)) {
        draft.fail(start, `a signed update cannot use ${second} from inside ${first}. Give ${second} its own file`);
      }
    }
  }

  /** Qt gives no import to the code of an inline component. */
  #checkInline(draft: Draft, { root }: Qml) {
    for (const { name, start, end } of getObjects(root)) {
      const edit =
        name && draft.edits.find((edit) => edit.start >= start && edit.start < end && edit.text.includes(SHARED));

      if (edit)
        draft.fail(
          edit.start,
          `a signed update cannot find a file or a library from inside the component ${name}. Give ${name} its own file`,
        );
    }
  }

  /** Puts the libraries where all files find them, before the code of the app starts. */
  #linkLibraries() {
    return this.#add("ota: libraries", () =>
      [
        `.pragma library\n.import "${LAUNCHER}" as ${SHARED}\n`,
        ...[...this.#libraries].map((path, index) => `.import "${this.#linkScript(path)}" as Library${index}\n`),
        ...[...this.#libraries].map((path, index) => `${SHARED}.scripts[${JSON.stringify(path)}] = Library${index};\n`),
        "//x.js",
      ].join(""),
    );
  }
}

/** Turns the files of an app into texts that load without a host. */
export const linkApp = (files: readonly AppFile[], entry: string): LinkedApp => new Linker(files, entry).link();

/** Names the files in the links in place of their positions. A new file in the app then changes no text of the others. */
export const nameLinks = (files: readonly LinkedFile[]): LinkedFile[] => {
  const names: string[] = [];

  return files.map(({ name, text }) => {
    const named = text.replace(LINKS, (_, position) => `${LINK}:${names[Number(position)]}${LINK}`);
    // The name of such a file has the position of its target.
    const stable = name.startsWith(FOLDER) ? `${FOLDER}${named.slice(1, -2).replaceAll(LINK, "")}` : name;

    names.push(stable);

    return { name: stable, text: named };
  });
};
