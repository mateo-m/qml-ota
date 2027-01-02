import { hashText, isFile, isSigned } from "./check.mjs";
import { MOST_STATEMENT, MOST_TEXT, createAddresses, createStatement, measureList } from "./format.mjs";

const readUpdate = (text, { id, version, revision, keys, entry, launcher }) => {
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
