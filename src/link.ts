import { posix } from "node:path";

import { type Token, isOpen, readTokens } from "./tokens.js";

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
};

type Edit = { readonly start: number; readonly end: number; readonly text: string };

type Import = {
  readonly target: string;
  readonly qualifier: string | undefined;
  readonly start: number;
  readonly end: number;
};

const LINK = "\u0001";

const LINKS = new RegExp(`${LINK}(\\d+)${LINK}`, "g");

const LAUNCHER = `${LINK}ota${LINK}`;

// Qt looks for the folder of a file after the last slash of its address. Only this one stays a slash there.
const SLASH = `${LINK}/${LINK}`;

/** The name of `qml/signed/files.mjs` in the linked files. */
const SHARED = "OtaFiles";

const CODE = /\.(?:qml|m?js)$/;

const SCRIPT = /\.m?js$/;

const CLOSING = /^[)\]}]$/;

const OPENING = /^(?:[([{]|\$\{)$/;

const readLink = (link: string) => Number(link.replaceAll(LINK, ""));

const applyEdits = (text: string, edits: readonly Edit[]) => {
  let result = "";
  let position = 0;

  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (edit.start < position) continue;
    result += text.slice(position, edit.start) + edit.text;
    position = edit.end;
  }

  return result + text.slice(position);
};

/** Removes the comments and the space that the code does not need. Each address holds the files below it, so every character counts many times. */
const findSpace = (text: string, tokens: readonly Token[]): Edit[] =>
  [...tokens, undefined].map((token, index) => {
    const before = tokens[index - 1];
    const start = before?.end ?? 0;
    const end = token?.start ?? text.length;

    if (!before || !token || start === end) return { start, end, text: "" };
    if (token.isOnNewLine) return { start, end, text: /^[{([,;]$/.test(before.text) || /^[)\]}]$/.test(token.text) ? "" : "\n" };

    return { start, end, text: [before, token].some((next) => /^[{}()[\],;:=]$/.test(next.text)) ? "" : " " };
  });

const ESCAPE = /\\(?:x([\da-f]{2})|u([\da-f]{4})|(.))/gi;

const readString = ({ text }: Token) =>
  text
    .slice(1, -1)
    .replace(ESCAPE, (_, short?: string, long?: string, other = "") =>
      short || long ? String.fromCharCode(Number.parseInt(`${short ?? long}`, 16)) : other,
    );

const isMark = (token: Token | undefined, text: string) => token?.kind === "mark" && token.text === text;

const isName = (token: Token | undefined, text: string) => token?.kind === "name" && token.text === text;

const isType = (token: Token | undefined) => token?.kind === "name" && /^\p{Lu}/u.test(token.text);

const joinFolder = (path: string) => (posix.dirname(path) === "." ? "" : `${posix.dirname(path)}/`);

/** The position after the value that starts at `start`. */
const findEnd = (tokens: readonly Token[], start: number, isArgument: boolean) => {
  let depth = 0;

  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index] as Token;

    if (depth === 0) {
      const before = tokens[index - 1] as Token;
      const isOperator = (token.kind === "mark" && !/^(?:\{|\+\+|--)$/.test(token.text)) || /^(?:instanceof|in)$/.test(token.text);

      if (isMark(token, isArgument ? "," : ";") || CLOSING.test(token.text)) return index;
      if (!isArgument && index > start && token.isOnNewLine && !isOpen(before) && !isOperator) return index;
    }

    if (token.kind !== "mark") continue;
    if (OPENING.test(token.text)) depth++;
    if (CLOSING.test(token.text)) depth--;
  }

  return tokens.length;
};

/** Where the values of address properties start in the QML objects of a file. */
const findAddressValues = (tokens: readonly Token[], start: number, addressNames: ReadonlySet<string>) => {
  const values: number[] = [];
  const braces: ("object" | "elements" | "code")[] = [];

  const findFirst = (last: number) => {
    let first = last;

    while (isMark(tokens[first - 1], ".")) first -= 2;

    return first;
  };

  const startsMember = (first: number) => {
    const before = tokens[first - 1];

    return !before || /^[{};]$/.test(before.text) || (tokens[first]?.isOnNewLine === true && !isOpen(before));
  };

  const readBrace = (index: number) => {
    const before = tokens[index - 1];
    const first = findFirst(index - 1);

    if (before?.kind !== "name") return "code";
    if (before.text === "ListElement") return "elements";
    if (isName(tokens[first - 1], "on")) return "object";
    if (isType(before)) return /^(?:class|extends|enum)$/.test(tokens[first - 1]?.text ?? "") ? "code" : "object";

    return braces.at(-1) === "object" && startsMember(first) ? "object" : "code";
  };

  for (let index = start; index < tokens.length; index++) {
    const token = tokens[index] as Token;

    if (token.kind !== "mark") continue;
    if (OPENING.test(token.text)) braces.push(token.text === "{" ? readBrace(index) : "code");
    if (CLOSING.test(token.text)) braces.pop();
    if (token.text !== ":" || braces.at(-1) !== "object" || !addressNames.has(tokens[index - 1]?.text ?? "")) continue;

    let first = findFirst(index - 1);

    if (isName(tokens[first - 1], "alias")) continue;
    if (isName(tokens[first - 2], "property")) first -= 2;
    if (isName(tokens[first - 1], "readonly")) first--;
    if (!startsMember(first) || isMark(tokens[index + 1], "{")) continue;

    let last = index + 1;

    while (isMark(tokens[last + 1], ".")) last += 2;
    if (!isType(tokens[last]) || !isMark(tokens[last + 1], "{")) values.push(index + 1);
  }

  return values;
};

class Linker {
  readonly #contents: ReadonlyMap<string, Uint8Array>;
  readonly #entry: string;
  readonly #addressNames = new Set(["source"]);
  readonly #texts = new Map<string, string>();
  readonly #tokens = new Map<string, readonly Token[]>();
  readonly #linked: LinkedFile[] = [];
  readonly #links = new Map<string, string>();
  readonly #open: string[] = [];
  /** The scripts with one copy for the whole app. */
  readonly #libraries = new Set<string>();

  constructor(files: readonly AppFile[], entry: string) {
    this.#contents = new Map(files.map(({ path, bytes }) => [path, bytes]));
    this.#entry = entry;
  }

  link(): LinkedApp {
    const leftOut: { path: string; reason: string }[] = [];
    const paths = [...this.#contents.keys()].filter((path) => path !== this.#entry);

    // A file can set an address property that another file declares.
    for (let known = 0; known < this.#addressNames.size; ) {
      known = this.#addressNames.size;
      for (const path of this.#contents.keys()) if (CODE.test(path)) this.#findAddressNames(path);
    }

    for (const path of paths) {
      if (CODE.test(path) || posix.basename(path) === "qmldir") continue;

      const bytes = this.#contents.get(path) as Uint8Array;

      this.#linked.push({ name: path, text: `;base64,${Buffer.from(bytes).toString("base64")}` });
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

  #readTokens(path: string) {
    const known = this.#tokens.get(path);

    if (known) return known;

    const tokens = readTokens(this.#readText(path), path);
    const taken = tokens.find((token) => isName(token, SHARED));

    if (taken) this.#fail(path, taken, `a signed update uses the name ${SHARED} itself`);

    this.#tokens.set(path, tokens);

    return tokens;
  }

  #findAddressNames(path: string) {
    let tokens: readonly Token[];

    try {
      tokens = this.#readTokens(path);
    } catch {
      // The link of this file gives the same error.
      return;
    }

    tokens.forEach((token, index) => {
      const name = tokens[index + 2]?.text ?? "";

      if (!isName(token, "property")) return;
      if (isName(tokens[index + 1], "url")) this.#addressNames.add(name);
      if (!isName(tokens[index + 1], "alias")) return;

      let last = index + 4;

      while (isMark(tokens[last + 1], ".")) last += 2;
      if (this.#addressNames.has(tokens[last]?.text ?? "")) this.#addressNames.add(name);
    });
  }

  #fail(path: string, token: Token, reason: string): never {
    throw new Error(`${path}, line ${this.#readText(path).slice(0, token.start).split("\n").length}: ${reason}`);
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
  #findTarget(path: string, token: Token) {
    const address = readString(token);

    if (/^(?:file|qrc):/i.test(address) || address.startsWith("/")) return undefined;
    if (/^[a-z][a-z0-9+.-]+:/i.test(address)) this.#fail(path, token, `a signed update cannot import ${address}`);

    const target = posix.join(posix.dirname(path), address).replace(/\/$/, "");
    const file = SCRIPT.test(target) ? target : posix.join(target, "qmldir");

    if (!this.#contents.has(file)) this.#fail(path, token, `${file} is not in the update`);

    return target;
  }

  /** Gives each relative address in the code to `resolve`. */
  #editCalls(path: string, edits: Edit[]) {
    const tokens = this.#readTokens(path);
    const call = `${SHARED}.resolve(${JSON.stringify(joinFolder(path))}, `;

    const wrap = (start: number, isArgument: boolean) => {
      const end = findEnd(tokens, start, isArgument);
      const first = tokens[start];
      const last = tokens[end - 1];

      if (!first || !last || end <= start) return;
      edits.push({ start: first.start, end: first.start, text: call }, { start: last.end, end: last.end, text: ")" });
    };

    tokens.forEach((token, index) => {
      const owner = tokens[index - 2];
      const parenthesis = tokens[index + 1];
      const before = tokens[index - 1]?.text ?? "";

      if (isMark(token, "=") && isMark(owner, ".") && this.#addressNames.has(before)) wrap(index + 1, false);
      if (token.kind !== "name" || !owner || !isMark(tokens[index - 1], ".") || !parenthesis || !isMark(parenthesis, "(")) return;

      const name = isName(owner, "Qt") ? `Qt.${token.text}` : token.text;

      if (name === "Qt.include") this.#fail(path, token, "a signed update cannot use Qt.include()");
      if (name === "Qt.resolvedUrl") edits.push({ start: owner.start, end: parenthesis.end, text: call });
      if (name === "Qt.createComponent" || name === "setSource") wrap(index + 2, true);
    });

    return wrap;
  }

  #readScript(path: string) {
    const tokens = this.#readTokens(path);
    const isDirective = (index: number, name: string) =>
      isMark(tokens[index], ".") && (index === 0 || tokens[index]?.isOnNewLine) && isName(tokens[index + 1], name);

    return {
      tokens,
      isLibrary: path.endsWith(".mjs") || (isDirective(0, "pragma") && isName(tokens[2], "library")),
      hasImports: tokens.some((_, index) => isDirective(index, "import")),
    };
  }

  #linkScript(path: string): string {
    return this.#add(path, () => {
      const { tokens, isLibrary, hasImports } = this.#readScript(path);
      const isModule = path.endsWith(".mjs");
      const edits: Edit[] = [];

      this.#editCalls(path, edits);

      const usesShared = edits.length > 0;

      edits.push(...findSpace(this.#readText(path), tokens));

      tokens.forEach((token, index) => {
        const before = tokens[index - 1];
        const isAfterDot = isMark(tokens[index - 2], ".");
        const isImport = isModule
          ? !isAfterDot && (isName(before, "from") || isName(before, "import"))
          : isAfterDot && isName(before, "import");
        const target = token.kind === "string" && isImport ? this.#findTarget(path, token) : undefined;

        if (target) edits.push({ start: token.start, end: token.end, text: `"${this.#linkScript(target)}"` });
      });

      if (usesShared && isModule) edits.push({ start: 0, end: 0, text: `import * as ${SHARED} from "${LAUNCHER}";\n` });
      else if (usesShared && (isLibrary || hasImports)) {
        const start = isLibrary ? (tokens[2] as Token).end : 0;

        edits.push({ start, end: start, text: `\n.import "${LAUNCHER}" as ${SHARED}\n` });
      }

      return `${applyEdits(this.#readText(path), edits)}\n//x${posix.extname(path)}`;
    });
  }

  /** The lines of a `qmldir` that name a file of the update. */
  #readFolder(folder: string) {
    const path = posix.join(folder, "qmldir");

    if (!this.#contents.has(path)) return [];

    return this.#readText(path)
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*$/, "").trim().split(/\s+/))
      .flatMap((words) => {
        const name = /^(?:singleton|internal)$/.test(words[0] ?? "") ? words[1] : words[0];
        const target = posix.join(folder, words.at(-1) ?? "");

        if (!name || words.length < 2 || !CODE.test(target) || !this.#contents.has(target)) return [];

        return [{ name, target, words: words.slice(0, -1) }];
      });
  }

  /** The imports of a QML file, and the position of its root object. */
  #readHeader(path: string) {
    const tokens = this.#readTokens(path);
    const imports: Import[] = [];
    let index = 0;

    while (isName(tokens[index], "pragma") || isName(tokens[index], "import")) {
      const first = tokens[index++] as Token;
      const token = tokens[index] as Token;

      while (tokens[index] && !tokens[index]?.isOnNewLine && !isMark(tokens[index], ";")) index++;

      const last = tokens[index - 1] as Token;
      const qualifier = isName(tokens[index - 2], "as") ? last.text : undefined;

      if (isMark(tokens[index], ";")) index++;

      const target = token?.kind === "string" ? this.#findTarget(path, token) : undefined;

      if (target === undefined) continue;
      if (SCRIPT.test(target) && !qualifier) this.#fail(path, token, `the import of ${target} has no name`);
      imports.push({ target, qualifier, start: first.start, end: last.end });
    }

    return { imports, root: index };
  }

  #linkQml(path: string): string {
    return this.#add(path, () => {
      const tokens = this.#readTokens(path);
      const { imports, root } = this.#readHeader(path);
      const edits: Edit[] = findSpace(this.#readText(path), tokens);
      const wrap = this.#editCalls(path, edits);

      for (const start of findAddressValues(tokens, root, this.#addressNames)) wrap(start, false);

      // A script without imports of its own sees the names of the QML file that imports it.
      const guests = imports
        .filter(({ target }) => SCRIPT.test(target))
        .map(({ target }) => this.#readScript(target))
        .filter(({ isLibrary, hasImports }) => !isLibrary && !hasImports);

      const used = new Set(
        [tokens.slice(root), ...guests.map((script) => script.tokens)].flatMap((list) =>
          list.flatMap((token, index) => (isType(token) && !isMark(list[index - 1], ".") ? [token.text] : [])),
        ),
      );

      const worker = tokens.find((token, index) => index >= root && isName(token, "WorkerScript"));

      if (worker) this.#fail(path, worker, "a signed update cannot have a WorkerScript, because its file must be on the device");

      /** Reads a library from the shared script. A copy of its text in each file that uses it makes a large update. */
      const shareLibrary = (target: string, names: readonly string[]) => {
        if (!this.#readScript(target).isLibrary) return false;
        this.#linkScript(target);
        this.#libraries.add(target);

        let isComplete = guests.length === 0;

        for (let index = root; index < tokens.length; index++) {
          const last = index + names.length * 2 - 2;
          const isUse = names.every((name, at) => {
            const position = index + at * 2;

            return isName(tokens[position], name) && (at === 0 || isMark(tokens[position - 1], "."));
          });

          if (!isUse || isMark(tokens[index - 1], ".")) continue;

          if (!isMark(tokens[last + 1], ".")) {
            isComplete = false;
            continue;
          }

          edits.push({
            start: (tokens[index] as Token).start,
            end: (tokens[last] as Token).end,
            text: `${SHARED}.scripts[${JSON.stringify(target)}]`,
          });
        }

        return isComplete;
      };

      /** The lines of a `qmldir` with the types of this folder that the file uses. */
      const linkFolder = (folder: string, qualifier?: string) => {
        const isQualified = (index: number) => isMark(tokens[index - 1], ".") && isName(tokens[index - 2], `${qualifier}`);
        const names = qualifier ? new Set(tokens.filter((_, index) => isQualified(index)).map(({ text }) => text)) : used;

        return this.#readFolder(folder).flatMap(({ name, target, words }) => {
          // A file that names its own type means the type of a module.
          if (!names.has(name) || target === path) return [];
          if (!SCRIPT.test(target)) return [[...words, this.#linkQml(target)].join(" ")];

          if (shareLibrary(target, qualifier ? [qualifier, name] : [name])) return [];

          return [[...words, this.#linkScript(target)].join(" ")];
        });
      };

      const ownTypes = linkFolder(posix.dirname(path));

      for (const { target, qualifier, start, end } of imports) {
        const isShared = SCRIPT.test(target) && shareLibrary(target, [qualifier as string]);
        const addresses = isShared
          ? []
          : SCRIPT.test(target)
            ? [this.#linkScript(target)]
            : linkFolder(target, qualifier).map((line) => this.#add(`qmldir: ${line.replaceAll(LINK, "")}`, () => `${line}\n#`));

        const name = qualifier ? ` as ${qualifier}` : "";

        edits.push({ start, end, text: addresses.map((address) => `import "${address}"${name}`).join("\n") });
      }

      const usesShared = guests.length > 0 || edits.some(({ text }) => text.startsWith(SHARED));
      const firstImport = tokens.slice(0, root).find((token) => isName(token, "import")) ?? tokens[root];
      const header = [
        path === this.#entry ? `import "${this.#linkLibraries()}" as ${SHARED}Libraries\n` : "",
        usesShared ? `import "${LAUNCHER}" as ${SHARED}\n` : "",
      ];

      if (firstImport) edits.push({ start: firstImport.start, end: firstImport.start, text: header.join("") });

      const text = applyEdits(this.#readText(path), edits);

      // Qt reads the text up to the last slash of the address also as the qmldir of the folder of this file. QML sees a comment there.
      return ownTypes.length > 0 ? `/* x\n${ownTypes.join("\n")}\n#${SLASH}*/${text}` : text;
    });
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
