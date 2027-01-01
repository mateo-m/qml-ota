export type Token = {
  readonly kind: "name" | "number" | "string" | "regex" | "template" | "mark";
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Whether a line ends between the token before and this one. */
  readonly isOnNewLine: boolean;
};

const SPACE = /(?:\s|\uFEFF|\/\/[^\n\r\u2028\u2029]*|\/\*[^]*?\*\/)+/y;

const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*/uy;

const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?/y;

const STRING = /"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'/y;

const REGEX = /\/(?:[^\\/[\n\r]|\\[^\n\r]|\[(?:[^\]\\\n\r]|\\[^\n\r])*\])+\/[a-z]*/y;

const TEMPLATE_TEXT = /(?:[^`\\$]|\\[^]|\$(?!\{))*/y;

const MARK = /=>|={2,3}|\.{3}|\+\+|--|&&|\|\||\?\?|\?\.(?!\d)|[^]/y;

const WORDS_BEFORE_A_VALUE =
  /^(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

/** Whether an expression goes on after this token. */
export const isOpen = ({ kind, text }: Token) =>
  kind === "mark" ? !/^(?:[)\]}]|\+\+|--)$/.test(text) : kind === "name" && WORDS_BEFORE_A_VALUE.test(text);

/** The tokens of QML or JavaScript. The texts of a template are tokens, and so is the code between them. */
export const readTokens = (text: string, path: string): Token[] => {
  const tokens: Token[] = [];
  let position = 0;
  let isOnNewLine = false;

  const match = (pattern: RegExp) => {
    pattern.lastIndex = position;

    return pattern.exec(text)?.[0];
  };

  const add = (kind: Token["kind"], part: string) => {
    tokens.push({ kind, text: part, start: position, end: position + part.length, isOnNewLine });
    position += part.length;
    isOnNewLine = false;
  };

  const fail = (): never => {
    throw new Error(`Cannot read ${path}, line ${text.slice(0, position).split("\n").length}`);
  };

  const readTemplate = () => {
    for (let quote = "`"; ; quote = "") {
      TEMPLATE_TEXT.lastIndex = position + quote.length;

      const part = quote + (TEMPLATE_TEXT.exec(text)?.[0] ?? "");

      if (text[position + part.length] === "`") return add("template", `${part}\``);
      add("template", part);
      if (!text.startsWith("${", position)) return fail();
      add("mark", "${");
      readUntil("}");
    }
  };

  const readUntil = (end: string | undefined) => {
    for (let depth = 0; ; ) {
      const space = match(SPACE);

      if (space) {
        isOnNewLine ||= /[\n\r]/.test(space);
        position += space.length;
      }

      const first = text[position];

      if (first === undefined) return end === undefined ? undefined : fail();

      const before = tokens.at(-1);
      const name = match(NAME);
      const number = /[\d.]/.test(first) ? match(NUMBER) : undefined;

      if (name) add("name", name);
      else if (number) add("number", number);
      else if (first === '"' || first === "'") add("string", match(STRING) ?? fail());
      else if (first === "`") readTemplate();
      else if (first === "/" && (!before || isOpen(before)) && match(REGEX)) add("regex", match(REGEX) ?? fail());
      else {
        const mark = match(MARK) ?? fail();

        add("mark", mark);
        if (mark === "{") depth++;
        if (mark === "}" && depth-- === 0) return end === undefined ? fail() : undefined;
      }
    }
  };

  readUntil(undefined);

  return tokens;
};
