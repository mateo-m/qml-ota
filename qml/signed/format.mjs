// The publisher and the launcher both use this file. An installed launcher keeps its copy, so a change here needs a new domain line.
// The line has the name of this project from before 0.3.0, because the installed launchers expect it.
export const DOMAIN = "qml-ota signed update 1";

/** The first line for the list of parts of an update. Without its own line, a host could give one signature for the other text. */
export const PARTS_DOMAIN = "quilm parts of an update 1";

/** The most characters in a signed file. A larger one from a hostile host would keep the launcher busy for too long. */
export const MOST_TEXT = 16000000;

/** The most characters in the text that the key signs. */
export const MOST_STATEMENT = 200000;

/** Counts the characters that the list of files adds to the signed text, before there is a hash. */
export const measureList = (files) => files.reduce((sum, { name }) => sum + 66 + name.length, 0);

/** The text that the key signs. `hashes` are the SHA-256 hashes of the texts of the files, in the same order. */
export const createStatement = ({ id, api, version, revision, files }, hashes, domain = DOMAIN) =>
  [domain, id, api, version, revision, ...files.map(({ name }, index) => `${hashes[index]} ${name}`)].join("\n") + "\n";

const encode = (text) => text.replace(/[^!$&-.0->@-Z^-~[\]]+/g, encodeURIComponent);

const nest = (address) => address.replace(/%/g, "%25").replace(/\//g, "%2F");

/** The `data:` address of each file. `launcher` is the address of `files.mjs`. */
export const createAddresses = (files, launcher) => {
  const addresses = [];
  const named = new Map();

  for (const { name, text } of files) {
    const parts = text.split("\u0001").map((part, index) => {
      if (index % 2 === 0) return encode(part);
      if (part === "/") return part;
      if (part === "ota") return encode(launcher);

      // A part names another one by its name, which stays the same when a version has more files.
      return nest(part[0] === ":" ? named.get(part.slice(1)) : addresses[part]);
    });
    const address = "data:" + parts.join("");

    named.set(name, address);
    addresses.push(address);
  }

  return addresses;
};

/** The address of a QML file with this address as its root type. Qt 5.15 changes each `%2F` of a text that goes into an address property, and this address has none. */
export const wrapPage = (address) => {
  const folder = "data:," + encode("Page 1.0 ") + nest(address) + encode("\n#");

  const page = "data:," + encode('import\t"') + nest(folder) + encode('"as\tOta\nOta.Page{}');

  // Qt writes these characters in this form, so a comparison with an address property finds the same text.
  return page.replace(/[{}<>|^`]/g, encodeURIComponent);
};
