import { MOST_STATEMENT, MOST_TEXT, createAddresses, createStatement, measureList } from "./format.mjs";
import nacl from "./nacl.mjs";
import sha256 from "./sha256.mjs";

const toHex = (bytes) => Array.from(bytes, (byte) => (256 + byte).toString(16).slice(1)).join("");

const fromHex = (text) => Uint8Array.from(text.match(/../g), (pair) => parseInt(pair, 16));

// encodeURIComponent() throws for text that is not valid Unicode, so two different texts never have the same bytes.
const toBytes = (text) => {
  const encoded = unescape(encodeURIComponent(text));
  const bytes = new Uint8Array(encoded.length);

  for (let index = 0; index < bytes.length; index++) bytes[index] = encoded.charCodeAt(index);

  return bytes;
};

export const hashText = (text) => toHex(sha256(toBytes(text)));

export const isSigned = (key, signatures, statement) => {
  const signature = signatures[key];

  if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) return false;

  return nacl.sign.detached.verify(toBytes(statement), fromHex(signature), fromHex(key));
};

// A line break in a name could make one file look like two in the statement.
export const isFile = ({ name }) => typeof name === "string" && !/[\r\n]/.test(name);

/** The addresses of the files in the text of a signed file. It throws when the launcher must not open them. `quilm explain` uses it too. */
export const readUpdate = (text, { id, version, revision, keys, entry, launcher }) => {
  if (text.length > MOST_TEXT) throw new Error("the answer is too long");

  const { signatures, files } = JSON.parse(text);

  if (!files.every((file) => isFile(file) && typeof file.text === "string")) throw new Error("the list of files is damaged");
  if (measureList(files) > MOST_STATEMENT) throw new Error("the list of files is too long");

  const hashes = files.map(({ text }) => hashText(text));
  const statement = createStatement({ id, api: 1, version, revision, files }, hashes);

  if (!keys.some((key) => isSigned(key, signatures, statement))) throw new Error("no signature of a key in publicKeys fits these files");
  if (files[files.length - 1].name !== entry) throw new Error("the entry is not " + entry);

  const list = createAddresses(files, launcher);
  const addresses = {};

  files.forEach((file, index) => {
    addresses[file.name] = list[index];
  });

  return { addresses };
};
