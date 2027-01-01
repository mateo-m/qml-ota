import { wrapPage } from "./format.mjs";

/** The libraries of the update. Each one has a single copy, as in an update without a signature. */
export const scripts = {};

const state = { addresses: {} };

export const setAddresses = (addresses) => {
  state.addresses = addresses;
};

/** Finds a relative address as Qt does, and gives the checked file. Qt gets any other value as it is, and it reports an address that it cannot open. */
export const resolve = (folder, source) => {
  if (typeof source !== "string" || source === "") return source;

  const names = [];

  for (const name of (folder + source).split("/")) {
    if (name === "..") names.pop();
    else if (name !== ".") names.push(name);
  }

  const path = names.join("/");

  if (!Object.prototype.hasOwnProperty.call(state.addresses, path)) return source;

  return /\.qml$/.test(path) ? wrapPage(state.addresses[path]) : state.addresses[path];
};
