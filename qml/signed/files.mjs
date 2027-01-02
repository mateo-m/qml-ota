import { wrapPage } from "./format.mjs";

/** The libraries of the update. Each one has a single copy, as in an update without a signature. */
export const scripts = {};

const state = { addresses: {} };

const LIBRARIES = "ota: libraries";

/** The libraries of each version that ran. Qt runs the script that fills `scripts` only once, so a version that comes back needs them again. */
const known = {};

export const setAddresses = (addresses) => {
  known[state.addresses[LIBRARIES]] = Object.assign({}, scripts);
  state.addresses = addresses;
  Object.assign(scripts, known[addresses[LIBRARIES]]);
};

/** Finds a relative address as Qt does, and gives the checked file. Qt gets any other value as it is, and it reports an address that it cannot open. */
export const resolve = (folder, source) => {
  // The address of a signal with a `url` is an object, and it is still relative.
  const address = source !== null && typeof source === "object" ? String(source) : source;

  if (typeof address !== "string" || address === "" || /^[a-z][a-z0-9+.-]+:/i.test(address)) return source;

  const names = [];

  for (const name of (folder + address.replace(/[?#].*$/, "")).split("/")) {
    if (name === "..") names.pop();
    else if (name !== ".") names.push(name);
  }

  const path = names.join("/");

  if (!Object.prototype.hasOwnProperty.call(state.addresses, path)) return source;

  return /\.qml$/.test(path) ? wrapPage(state.addresses[path]) : state.addresses[path];
};

/** `Qt.resolvedUrl` for a file in this folder. */
export const from = (folder) => (source) => resolve(folder, source);

/** Sets a property that can have the name of an address property and hold a text. Only an address is an object, also when it is empty. */
export const set = (folder, target, name, value, write) => {
  const isAddress = target[name] !== null && typeof target[name] === "object";
  const find = () => (typeof value === "function" ? function () { return resolve(folder, value.call(this)); } : resolve(folder, value));

  write(target, isAddress ? find() : value);

  return value;
};
