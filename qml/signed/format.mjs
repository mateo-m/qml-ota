// The publisher and the launcher both use this file. An installed launcher keeps its copy, so a change here needs a new domain line.
export const DOMAIN = "qml-ota signed update 1";

/** The text that the key signs. `hashes` are the SHA-256 hashes of the texts of the files, in the same order. */
export const createStatement = ({ id, api, version, revision, files }, hashes) =>
  [DOMAIN, id, api, version, revision, ...files.map(({ name }, index) => `${hashes[index]} ${name}`)].join("\n") + "\n";

const encode = (text) => text.replace(/[^!$&-.0->@-Z^-~[\]]+/g, encodeURIComponent);

const nest = (address) => address.replace(/%/g, "%25").replace(/\//g, "%2F");

/** The `data:` address of each file. `launcher` is the address of `files.mjs`. */
export const createAddresses = (files, launcher) => {
  const addresses = [];

  for (const { text } of files) {
    const parts = text.split("\u0001").map((part, index) => {
      if (index % 2 === 0) return encode(part);
      if (part === "/") return part;
      if (part === "ota") return encode(launcher);

      return nest(addresses[part]);
    });

    addresses.push("data:" + parts.join(""));
  }

  return addresses;
};

/** The address of a QML file with this address as its root type. Qt 5.15 changes each `%2F` of a text that goes into an address property, and this address has none. */
export const wrapPage = (address) => {
  const folder = "data:," + encode("Page 1.0 ") + nest(address) + encode("\n#");

  return "data:," + encode('import "') + nest(folder) + encode('" as Ota\nOta.Page {}');
};
