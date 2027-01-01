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

const isSignedBy = (key, signatures, statement) => {
  const signature = signatures[key];

  if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) return false;

  return nacl.sign.detached.verify(statement, fromHex(signature), fromHex(key));
};

// A line break in a name could make one file look like two in the statement.
const isFile = ({ name, text }) => typeof text === "string" && typeof name === "string" && !/[\r\n]/.test(name);

const readUpdate = (text, { id, version, revision, keys, entry, launcher }) => {
  if (text.length > MOST_TEXT) throw new Error("the answer is too long");

  const { signatures, files } = JSON.parse(text);

  if (!files.every(isFile)) throw new Error("the list of files is damaged");
  if (measureList(files) > MOST_STATEMENT) throw new Error("the list of files is too long");

  const hashes = files.map((file) => toHex(sha256(toBytes(file.text))));
  const statement = toBytes(createStatement({ id, api: 1, version, revision, files }, hashes));

  if (!keys.some((key) => isSignedBy(key, signatures, statement))) throw new Error("no signature of a key in publicKeys fits these files");
  if (files[files.length - 1].name !== entry) throw new Error("the entry is not " + entry);

  const list = createAddresses(files, launcher);
  const addresses = {};

  files.forEach((file, index) => {
    addresses[file.name] = list[index];
  });

  return { addresses };
};

WorkerScript.onMessage = (request) => {
  const xhr = new XMLHttpRequest();

  xhr.onreadystatechange = () => {
    if (xhr.readyState !== 4) return;

    let answer;

    try {
      if (xhr.status !== 200) throw new Error("status " + xhr.status);
      answer = readUpdate(xhr.responseText, request);
    } catch (error) {
      answer = { problem: String(error) };
    }

    WorkerScript.sendMessage(answer);
  };
  xhr.open("GET", request.address);
  xhr.send();
};
