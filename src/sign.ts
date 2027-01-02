import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";

import {
  MOST_STATEMENT,
  MOST_TEXT,
  PARTS_DOMAIN,
  createAddresses,
  createStatement,
  measureList,
} from "../qml/signed/format.mjs";
import { type LinkedFile, nameLinks } from "./link.js";

// Qt 5.15 takes 40 to 60 bytes of memory for each character of an address.
const MOST_CHARACTERS = 8_000_000;

export type KeyPair = {
  /** 64 hexadecimal characters for `publicKeys` of the launcher. */
  readonly publicKey: string;
  /** The secret text, in the PEM format. */
  readonly privateKey: string;
};

const readPrivateKey = (text: string) => {
  try {
    const key = createPrivateKey(text);

    if (key.asymmetricKeyType === "ed25519") return key;
  } catch {
    // The message of Node.js can have a part of the text.
  }

  throw new Error("The private key is not an Ed25519 key in the PEM format");
};

/** The public key of a private key, as the launcher wants it. */
export const readPublicKey = (privateKey: string) =>
  Buffer.from(`${createPublicKey(readPrivateKey(privateKey)).export({ format: "jwk" }).x}`, "base64url").toString(
    "hex",
  );

/** Makes a new key pair. Keep the private key out of the app and out of its repository. */
export const createKeyPair = (): KeyPair => {
  const privateKey = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();

  return { publicKey: readPublicKey(privateKey), privateKey };
};

type Release = {
  readonly id: string;
  readonly api: number;
  readonly version: string;
  readonly revision: string;
  readonly files: readonly LinkedFile[];
};

const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

/** ASCII, so the character set that a host names does not change the text. */
const writeJson = (value: unknown) =>
  `${JSON.stringify(value).replace(
    /[^\0-~]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )}\n`;

const checkSize = (files: readonly LinkedFile[]) => {
  const addresses = createAddresses(files, "file:///app/ota/signed/files.mjs");
  const length = addresses.reduce((sum, address) => (address.startsWith("data:,") ? sum + address.length : sum), 0);

  if (length > MOST_CHARACTERS) {
    throw new Error(
      `The signed update is too large for Qt: ${length} characters in the addresses of its code, and the limit is ${MOST_CHARACTERS}`,
    );
  }

  if (measureList(files) > MOST_STATEMENT) {
    throw new Error(
      `The signed update has too many files: ${files.length} with ${measureList(files)} characters in their list, and the limit is ${MOST_STATEMENT}`,
    );
  }
};

const signFiles = (release: Release, privateKeys: readonly string[], domain?: string) => {
  const hashes = release.files.map(({ text }) => hashText(text));
  const statement = Buffer.from(createStatement(release, hashes, domain));
  const signatures = privateKeys.map((key): [string, string] => [
    readPublicKey(key),
    sign(null, statement, readPrivateKey(key)).toString("hex"),
  ]);

  return { hashes, signatures: Object.fromEntries(signatures) };
};

const checkLength = (length: number) => {
  if (length > MOST_TEXT)
    throw new Error(`The signed update is too large: ${length} characters, and the limit is ${MOST_TEXT}`);
};

/** The text of the signed file of a revision. */
export const signRelease = (release: Release, privateKeys: readonly string[]) => {
  checkSize(release.files);

  const { signatures } = signFiles(release, privateKeys);
  const text = writeJson({ signatures, files: release.files });

  checkLength(text.length);

  return text;
};

/** The same files for a launcher that keeps them. It downloads the list, and then only the parts that it does not have. */
export const createParts = (release: Release, privateKeys: readonly string[]) => {
  checkSize(release.files);

  const files = nameLinks(release.files);
  const { hashes, signatures } = signFiles({ ...release, files }, privateKeys, PARTS_DOMAIN);
  const list = writeJson({ signatures, files: files.map(({ name }, index) => ({ name, hash: hashes[index] })) });

  checkLength(list.length);
  checkLength(files.reduce((sum, { text }) => sum + text.length, 0));

  return { list, parts: new Map(files.map(({ text }, index) => [hashes[index] as string, writeJson(text)])) };
};
