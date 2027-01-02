import { type AnyNode, type Options, Parser, type Token, type TokenType, tokTypes } from "acorn";

export type Use = { readonly name: string; readonly start: number };

export type Value = { readonly node: AnyNode } | { readonly objects: readonly QmlObject[] };

export type Member =
  | { readonly kind: "property"; readonly name: string; readonly type: string; readonly value?: Value | undefined }
  | { readonly kind: "binding"; readonly path: readonly string[]; readonly value: Value }
  | { readonly kind: "group"; readonly path: readonly string[]; readonly object: QmlObject }
  | { readonly kind: "object" | "component"; readonly object: QmlObject }
  | { readonly kind: "function"; readonly node: AnyNode };

export type QmlObject = {
  /** The name of an inline component, or the type of the object. It is empty for a group such as `anchors { }`. */
  readonly name: string;
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly members: readonly Member[];
};

/** A line with `import` or `.import`. */
export type Import = {
  readonly start: number;
  readonly end: number;
  /** The address in quotes. An import of a module has none. */
  readonly address?: string | undefined;
  readonly version?: string | undefined;
  readonly qualifier?: string | undefined;
};

export type Code = {
  readonly tokens: readonly Token[];
  readonly imports: readonly Import[];
};

export type Qml = Code & {
  /** The position of the first import, or of the root object. */
  readonly start: number;
  readonly root: QmlObject;
  /** The types that the QML names, without the code in its values. */
  readonly types: readonly Use[];
};

export type Script = Code & {
  /** The position after the lines with `.pragma` and `.import`. */
  readonly start: number;
  readonly isLibrary: boolean;
  readonly program: AnyNode;
};

/** The parts of acorn that its plugins use, and that its types leave out. */
type Core = {
  type: TokenType;
  value: unknown;
  start: number;
  end: number;
  lastTokEnd: number;
  readonly input: string;
  nextToken(): void;
  next(): void;
  eat(type: TokenType): boolean;
  expect(type: TokenType): void;
  semicolon(): void;
  unexpected(): never;
  parse(): AnyNode;
  parseStatement(context: null): AnyNode;
  parseExpression(): AnyNode;
  parseBindingListItem(param: AnyNode): AnyNode;
  parseFunctionParams(node: AnyNode): void;
  parseExprOp(left: AnyNode, start: number, location: unknown, precedence: number, isInFor: boolean): AnyNode;
  skipLineComment(size: number): void;
  pos: number;
  getTokenFromCode(code: number): void;
  readWord1(): string;
  readEscapedChar(isInTemplate: boolean): string;
  finishToken(type: TokenType, value: unknown): void;
  readString(quote: number): void;
};

const Base = Parser as unknown as new (options: Options, input: string) => Core;

const SPACE = String.raw`(?:\s|//[^\n\r]*(?![^\n\r])|/\*[^*]*\*+(?:[^/*][^*]*\*+)*/)*`;

const NAME = String.raw`[\w$\u0080-\uffff]+`;

const OBJECT = new RegExp(`${NAME}(?:${SPACE}\\.${SPACE}${NAME})*${SPACE}\\{`, "y");

const LIST = new RegExp(`\\[${SPACE}${OBJECT.source}`, "y");

// QML reads braces with a quoted or numeric first key as an object, and all others as a block.
const QUOTED_KEY = new RegExp(String.raw`\{${SPACE}(?:"[^"\n]*"|'[^'\n]*'|[\d.]+)${SPACE}:`, "y");

const IS_BINDING = new RegExp(`${SPACE}[:.{]`, "y");

const MODIFIER = "property|readonly|default|required|virtual|override|final";

const IS_MODIFIER = new RegExp(`^(?:${MODIFIER})$`);

const REQUIRED_NAME = new RegExp(String.raw`required\b${SPACE}(?!(?:${MODIFIER})\b|[:.{])${NAME}`, "y");

const DIRECTIVE = new RegExp(`${SPACE}(\\.(pragma|import)\\b[^\\n\\r]*)`, "y");

const SCRIPT_IMPORT = /^\.import\s+(?:"([^"]*)"|'([^']*)'|[\w.]+(?:\s+\d+\.\d+)?)\s+as\s+(\w+)/;

// The precedence of `<` and `instanceof`. QML has `as` next to them.
const RELATIONAL = 7;

const isAt = (pattern: RegExp, text: string, position: number) => {
  pattern.lastIndex = position;

  return pattern.test(text);
};

export const isTypeName = (name: string) => /^\p{Lu}/u.test(name);

export const findLine = (text: string, position: number) => text.slice(0, position).split("\n").length;

const STATEMENTS = new Set([
  tokTypes.braceL,
  tokTypes.semi,
  tokTypes._if,
  tokTypes._switch,
  tokTypes._try,
  tokTypes._with,
]);

/** Reads QML objects, and leaves the code in them to acorn. */
class Reader extends Base {
  readonly tokens: Token[];
  readonly types: Use[] = [];
  readonly #path: string;

  constructor(path: string, text: string, isModule: boolean) {
    const tokens: Token[] = [];

    const sourceType = isModule ? "module" : "script";

    // The block of a binding can have a `return`.
    super(
      { ecmaVersion: 2021, sourceType, allowReserved: true, allowReturnOutsideFunction: true, onToken: tokens },
      text,
    );
    this.tokens = tokens;
    this.#path = path;
  }

  raise(position: number, message: string): never {
    throw new Error(`Cannot read ${this.#path}, line ${findLine(this.input, position)}: ${message}`);
  }

  raiseRecoverable(position: number, message: string) {
    this.raise(position, message);
  }

  // Acorn takes `a<!--b` for a comment, and Qt for a comparison.
  override skipLineComment(size: number) {
    if (size !== 2) this.raise(this.start, "write a space in <!-- and in -->");
    super.skipLineComment(size);
  }

  // A name such as `@Deprecated` starts an annotation.
  override getTokenFromCode(code: number) {
    if (code !== 64) return super.getTokenFromCode(code);
    this.pos++;
    this.finishToken(tokTypes.name, `@${this.readWord1()}`);
  }

  // A text in quotes can go on after the end of a line in Qt.
  override readString(quote: number) {
    let text = "";

    this.pos++;

    while (this.input.charCodeAt(this.pos) !== quote) {
      if (this.pos >= this.input.length) this.raise(this.start, "a text has no end");
      text += this.input[this.pos] === "\\" ? this.readEscapedChar(false) : this.input[this.pos++];
    }

    this.pos++;
    this.finishToken(tokTypes.string, text);
  }

  override parseBindingListItem(param: AnyNode) {
    if (this.eat(tokTypes.colon)) this.#readType();

    return param;
  }

  override parseFunctionParams(node: AnyNode) {
    super.parseFunctionParams(node);
    if (this.eat(tokTypes.colon)) this.#readType();
  }

  override parseExprOp(left: AnyNode, start: number, location: unknown, precedence: number, isInFor: boolean): AnyNode {
    if (precedence >= RELATIONAL || this.type !== tokTypes.name || this.value !== "as") {
      return super.parseExprOp(left, start, location, precedence, isInFor);
    }

    this.next();
    this.#readType();

    // A cast covers the same value, so the code that follows needs only its new end.
    const cast = { ...left, start, end: this.lastTokEnd };

    return this.parseExprOp(cast, start, location, precedence, isInFor);
  }

  readQml(): Qml {
    this.nextToken();

    const imports: Import[] = [];

    let first: number | undefined;

    while (this.value === "pragma" || this.type === tokTypes._import) {
      const isImport = this.type === tokTypes._import;
      const { start } = this;

      this.next();

      if (!isImport) {
        this.#readName();

        // `pragma ComponentBehavior: Bound` and `pragma Translator: "Name"` are of Qt 6.
        if (this.eat(tokTypes.colon)) {
          do if (!this.eat(tokTypes.string)) this.#readName();
          while (this.eat(tokTypes.comma));
        }

        this.eat(tokTypes.semi);
        continue;
      }

      const address = this.type === tokTypes.string ? String(this.value) : undefined;

      if (address === undefined) this.#readPath();
      else this.next();

      const version = this.type === tokTypes.num ? this.input.slice(this.start, this.end) : undefined;

      if (version) this.next();

      const qualifier = this.#eatWord("as") ? this.#readName() : undefined;

      this.eat(tokTypes.semi);
      first ??= start;
      imports.push({ start, end: this.lastTokEnd, address, version, qualifier });
    }

    first ??= this.start;

    this.#skipAnnotations();

    const root = this.#readObject();

    if (this.type !== tokTypes.eof) this.unexpected();

    return { tokens: this.tokens, imports, start: first, root, types: this.types };
  }

  #eatWord(word: string) {
    const isNext = this.value === word;

    if (isNext) this.next();

    return isNext;
  }

  #readName() {
    if (this.type !== tokTypes.name && !this.type.keyword) this.unexpected();

    const name = String(this.value);

    this.next();

    return name;
  }

  #readPath() {
    const path = [this.#readName()];

    while (this.eat(tokTypes.dot)) path.push(this.#readName());

    return path;
  }

  /** Reads a type such as `int`, `Theme.Title` or `list<Item>`. */
  #readType(): string {
    const { start } = this;
    const name = this.#readPath().join(".");

    this.types.push({ name, start });

    if (this.#eatWord("<")) {
      this.#readType();
      if (!this.#eatWord(">")) this.unexpected();
    }

    return name;
  }

  #readObject(name = ""): QmlObject {
    const { start } = this;
    const type = this.#readType();

    return this.#readMembers(name, type, start);
  }

  #readMembers(name: string, type: string, start: number): QmlObject {
    const members: Member[] = [];

    this.expect(tokTypes.braceL);
    while (this.type !== tokTypes.braceR) members.push(...this.#readMember());
    this.next();

    return { name, type, start, end: this.lastTokEnd, members };
  }

  #skipAnnotations() {
    while (this.type === tokTypes.name && String(this.value).startsWith("@")) {
      const { start } = this;

      this.#readPath();
      if (this.type === tokTypes.braceL) this.#readMembers("", "", start);
    }
  }

  #readMember(): Member[] {
    this.#skipAnnotations();

    // `required width` is about a property of the type.
    if (isAt(REQUIRED_NAME, this.input, this.start)) {
      this.next();
      this.#readName();
      this.eat(tokTypes.semi);

      return [];
    }

    if (this.type === tokTypes._function) return [{ kind: "function", node: this.parseStatement(null) }];

    // All these words are also good names of properties.
    if (!isAt(IS_BINDING, this.input, this.end)) {
      if (IS_MODIFIER.test(String(this.value))) return [this.#readProperty()];
      if (this.value === "signal") return this.#readSignal();
      if (this.value === "enum") return this.#readEnum();

      if (this.value === "component") {
        this.next();

        const name = this.#readName();

        this.expect(tokTypes.colon);

        return [{ kind: "component", object: this.#readObject(name) }];
      }
    }

    const { start } = this;
    const path = this.#readPath();

    if (this.eat(tokTypes.colon)) {
      // `Keys.onPressed` names the type `Keys`.
      const type = path.slice(
        0,
        path.findIndex((name) => !isTypeName(name)),
      );

      if (type.length > 0) this.types.push({ name: type.join("."), start });

      return [{ kind: "binding", path, value: this.#readValue() }];
    }

    if (!isTypeName(path.at(-1) ?? "")) return [{ kind: "group", path, object: this.#readMembers("", "", start) }];

    const type = path.join(".");

    this.types.push({ name: type, start });

    if (this.#eatWord("on")) this.#readPath();

    return [{ kind: "object", object: this.#readMembers("", type, start) }];
  }

  #readProperty(): Member {
    while (!this.#eatWord("property")) this.#readName();

    const type = this.#readType();
    const name = this.#readName();
    const value = this.eat(tokTypes.colon) ? this.#readValue() : undefined;

    if (!value) this.eat(tokTypes.semi);

    return { kind: "property", name, type, value };
  }

  #readSignal(): Member[] {
    this.next();
    this.#readName();

    if (this.eat(tokTypes.parenL)) {
      while (!this.eat(tokTypes.parenR)) {
        // `signal moved(int x)` or `signal moved(x: int)`
        this.#readType();
        if (this.eat(tokTypes.colon)) this.#readType();
        else this.#readName();
        if (this.type !== tokTypes.parenR) this.expect(tokTypes.comma);
      }
    }

    this.eat(tokTypes.semi);

    return [];
  }

  #readEnum(): Member[] {
    while (!this.eat(tokTypes.braceR)) {
      if (this.type === tokTypes.eof) this.unexpected();
      this.next();
    }

    return [];
  }

  #readValue(): Value {
    if (this.type !== tokTypes._try && isAt(OBJECT, this.input, this.start)) {
      const objects = [this.#readObject()];

      this.eat(tokTypes.semi);

      return { objects };
    }

    if (isAt(LIST, this.input, this.start)) {
      const objects: QmlObject[] = [];

      this.next();

      while (!this.eat(tokTypes.bracketR)) {
        objects.push(this.#readObject());
        if (this.type !== tokTypes.bracketR) this.expect(tokTypes.comma);
      }

      this.eat(tokTypes.semi);

      return { objects };
    }

    if (STATEMENTS.has(this.type) && !isAt(QUOTED_KEY, this.input, this.start))
      return { node: this.parseStatement(null) };

    const node = this.parseExpression();

    this.semicolon();

    return { node };
  }
}

export const readQml = (path: string, text: string) => new Reader(path, text, false).readQml();

/** Reads a script. Qt reads the lines with `.pragma` and `.import` before the code. */
export const readScript = (path: string, text: string): Script => {
  const imports: Import[] = [];

  let isLibrary = path.endsWith(".mjs");

  let start = 0;

  for (;;) {
    DIRECTIVE.lastIndex = start;

    const [all, line = "", word] = DIRECTIVE.exec(text) ?? [];

    if (all === undefined) break;

    const from = start + all.length - line.length;
    const [found, double, single, qualifier] = SCRIPT_IMPORT.exec(line) ?? [];

    if (word === "pragma" ? !/^\.pragma\s+library\b/.test(line) : !found) {
      throw new Error(`Cannot read ${path}, line ${findLine(text, from)}: ${line}`);
    }

    if (word === "pragma") isLibrary = true;
    else imports.push({ start: from, end: from + `${found}`.length, address: double ?? single, qualifier });

    start += all.length;
  }

  const reader = new Reader(
    path,
    text.slice(0, start).replace(/[^\n\r]/g, " ") + text.slice(start),
    path.endsWith(".mjs"),
  );

  return { program: reader.parse(), tokens: reader.tokens, imports, start, isLibrary };
};
