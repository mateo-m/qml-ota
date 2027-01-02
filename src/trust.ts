import { type AppFile, getObjects } from "./link.js";
import { type QmlObject, type Value, findLine, readQml } from "./read.js";

export const KEYS_PAGE = "https://github.com/mateo-m/quilm/wiki/Signing-keys";

/** An app that opens only the updates that one of its keys signed. */
export type Trust = {
  /** Where the keys are, for the messages. For example `main.qml, line 24`. */
  readonly place: string;
  /** Without an entry, the app opens each update. With `null`, only the running app knows its keys. */
  readonly keys: readonly string[] | null;
};

const readTexts = (value: Value) => {
  if (!("node" in value) || value.node.type !== "ArrayExpression") return null;

  const { elements } = value.node;
  const texts = elements.flatMap((element) =>
    element?.type === "Literal" && typeof element.value === "string" ? [element.value] : [],
  );

  return texts.length === elements.length ? texts : null;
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

    if (!text.includes("publicKeys")) return [];

    const objects = readObjects(path, text);

    if (!objects) return [{ place: path, keys: null }];

    return objects.flatMap(({ start, members }) =>
      members.flatMap((member) => {
        if (member.kind !== "binding" || member.path.join(".") !== "publicKeys") return [];

        const { value } = member;
        const keys = readTexts(value);
        const place = `${path}, line ${findLine(text, "node" in value ? value.node.start : start)}`;

        if (keys?.some((key) => !/^[a-f0-9]{64}$/.test(key))) {
          throw new Error(
            `${place}: this app refuses every update, because a text in publicKeys is not a public key. "quilm key" prints the public key of a file`,
          );
        }

        return [{ place, keys }];
      }),
    );
  });

/** Stops an update that all these apps refuse, and warns about the ones that trust only one key. */
export const checkTrust = (apps: readonly Trust[], signers: readonly string[]): string[] => {
  const isOpen = ({ keys }: Trust) => keys === null || keys.length === 0 || keys.some((key) => signers.includes(key));

  if (apps.length > 0 && !apps.some(isOpen)) {
    const places = apps.map(({ place }) => place).join(" and ");

    throw new Error(
      signers.length === 0
        ? `${places}: this app opens only signed updates, and this one has no signature. Publish it with --key, on the computer that has the private key`
        : `${places}: this app does not trust the key of this update, and would refuse it. The update has a signature of ${signers.join(" and ")}. Sign it with a key that is in publicKeys`,
    );
  }

  return apps
    .filter(({ keys }) => keys && new Set(keys).size === 1)
    .map(
      ({ place }) =>
        `${place}: this app trusts only one key. If you lose that key, you can no longer update the installed apps. Add a backup key before people install the next package: ${KEYS_PAGE}`,
    );
};
