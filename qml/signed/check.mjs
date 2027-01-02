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
