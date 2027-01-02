import { type AppFile, getObjects } from "./link.js";
import { type Value, findLine, readQml } from "./read.js";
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

/** The `publicKeys` of each launcher in these files, and why it cannot read them in a file. */
export const readTrust = (files: readonly AppFile[]) => {
  const problems: string[] = [];

  const readLaunchers = (path: string, text: string) => {
    try {
      return getObjects(readQml(path, text).root).filter(({ type }) => /(^|\.)UpdateLoader$/.test(type));
    } catch (error) {
      problems.push(`${(error as Error).message}. The publisher cannot check publicKeys in this file`);

      return [];
    }
  };

  const apps = files.flatMap(({ path, bytes }) => {
    const text = path.endsWith(".qml") ? Buffer.from(bytes).toString() : "";

    if (!text.includes("UpdateLoader")) return [];

    return readLaunchers(path, text).map(({ start, members }): Trust => {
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

  return { apps, problems };
};
