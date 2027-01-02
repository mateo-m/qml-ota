import { hashText, isFile, isSigned } from "../signed/check.mjs";
import { MOST_STATEMENT, MOST_TEXT, PARTS_DOMAIN, createAddresses, createStatement, measureList } from "../signed/format.mjs";

const MOST_REQUESTS = 6;

// Each message is one write on the device, and a write can stop the screen for some milliseconds.
const MOST_PARTS = 16;

const get = (address, onanswer) => {
  const xhr = new XMLHttpRequest();

  xhr.onreadystatechange = () => {
    if (xhr.readyState === 4) onanswer(xhr.status, xhr.responseText);
  };
  xhr.open("GET", address);
  xhr.send();
};

const readList = (text, { id, version, revision, keys, entry }) => {
  if (text.length > MOST_TEXT) throw new Error("the list of parts is too long");

  const { signatures, files } = JSON.parse(text);
  const isPart = (file) => isFile(file) && typeof file.hash === "string" && /^[a-f0-9]{64}$/.test(file.hash);

  if (!files.every(isPart)) throw new Error("the list of parts is damaged");
  if (measureList(files) > MOST_STATEMENT) throw new Error("the list of parts is too long");

  const hashes = files.map(({ hash }) => hash);
  const statement = createStatement({ id, api: 1, version, revision, files }, hashes, PARTS_DOMAIN);
  const key = keys.find((key) => isSigned(key, signatures, statement));

  if (keys.length > 0 && key === undefined) throw new Error("no signature of a key in publicKeys fits these parts");
  if (files[files.length - 1].name !== entry) throw new Error("the entry is not " + entry);

  return { key: key || "", files: files.map(({ name, hash }) => ({ name, hash })) };
};

const readPart = (status, text, hash) => {
  if (status !== 200) throw new Error("status " + status + " for the part " + hash);
  if (text.length > MOST_TEXT) throw new Error("a part is too long");

  const part = JSON.parse(text);

  if (typeof part !== "string" || hashText(part) !== hash) throw new Error("the part " + hash + " is damaged");

  return part;
};

const download = (request, send, attempt) => {
  const { channel, revision, known } = request;

  get(channel + revision + ".parts.json", (status, text) =>
    attempt(() => {
      // An older publisher does not write this list, and neither does a publisher that cannot make parts of the app.
      if (status === 404) return send({ kind: "absent" });
      if (status !== 200) throw new Error("status " + status + " for the list of parts");

      const { key, files } = readList(text, request);
      const isKnown = new Set(known);
      const missing = [...new Set(files.map(({ hash }) => hash))].filter((hash) => !isKnown.has(hash));
      const waiting = missing.slice();
      let parts = [];
      let left = missing.length;
      let size = 0;

      const getNext = () => {
        const hash = waiting.shift();

        if (hash === undefined) return;

        get(channel + "parts/" + hash + ".json", (status, text) =>
          attempt(() => {
            const part = readPart(status, text, hash);

            size += part.length;
            if (size > MOST_TEXT) throw new Error("the parts are too long");
            left -= 1;
            parts.push({ hash, text: part });

            if (left === 0 || parts.length === MOST_PARTS) {
              send({ kind: "parts", parts, progress: 1 - left / missing.length });
              parts = [];
            } else send({ kind: "progress" });

            if (left === 0) send({ kind: "complete", key, files });
            else getNext();
          }),
        );
      };

      if (left === 0) send({ kind: "complete", key, files });
      for (let index = 0; index < MOST_REQUESTS; index++) getNext();
    }),
  );
};

const link = ({ files, launcher }, send) => {
  const addresses = {};

  createAddresses(files, launcher).forEach((address, index) => {
    addresses[files[index].name] = address;
  });
  send({ kind: "linked", addresses });
};

WorkerScript.onMessage = (request) => {
  let isOver = false;
  const send = (answer) => WorkerScript.sendMessage(Object.assign({ job: request.job }, answer));

  const attempt = (action) => {
    if (isOver) return;

    try {
      action();
    } catch (error) {
      isOver = true;
      send({ kind: "refused", problem: String(error) });
    }
  };

  attempt(() => (request.channel ? download(request, send, attempt) : link(request, send)));
};
