import { type AppFile, getObjects } from "./link.js";
import { type QmlObject, type Value, findLine, readQml } from "./read.js";
import type { Trust } from "./trust.js";

// A person can write zeros until there is a second key. The launcher refuses them.
const isKey = (value: unknown) => typeof value === "string" && /^(?!0+$)[a-f0-9]{64}$/.test(value);

/** Without the keys when only the running app knows them. */
const readKeys = (value: Value) => {
  const node = "node" in value ? value.node : null;
  const isList = node?.type === "ArrayExpression";
  const literals = (isList ? node.elements : [node]).map((item) => (item?.type === "Literal" ? item : null));
  const texts = literals.flatMap((item) => (typeof item?.value === "string" ? [item.value] : []));

  return {
    isWrong: isList ? literals.some((item) => item && !isKey(item.value)) : literals[0] !== null,
    keys: isList && texts.length === literals.length ? texts : null,
  };
};

const readObjects = (path: string, text: string): readonly QmlObject[] | null => {
  try {
    return getObjects(readQml(path, text).root);
  } catch {
    // The link gives this error when the update needs the file.
    return null;
  }
};

/** The `publicKeys` of each launcher in these files. */
export const readTrust = (files: readonly AppFile[]): Trust[] =>
  files.flatMap(({ path, bytes }) => {
    const text = path.endsWith(".qml") ? Buffer.from(bytes).toString() : "";

    if (!text.includes("UpdateLoader")) return [];

    const launchers = readObjects(path, text)?.filter(({ type }) => /(^|\.)UpdateLoader$/.test(type)) ?? [];

    return launchers.map(({ start, members }) => {
      const [value] = members.flatMap((member) =>
        member.kind === "binding" && member.path.join(".") === "publicKeys" ? [member.value] : [],
      );
      const place = `${path}, line ${findLine(text, value && "node" in value ? value.node.start : start)}`;

      // Another file can still give it the keys.
      if (!value) return { place, keys: null };

      const { isWrong, keys } = readKeys(value);

      if (isWrong) {
        throw new Error(
          `${place}: this app refuses every update, because publicKeys is not a list of public keys. "quilm key" prints the public key of a file`,
        );
      }

      return { place, keys };
    });
  });
