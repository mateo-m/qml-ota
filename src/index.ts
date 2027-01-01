import { fileURLToPath } from "node:url";

export { isChannel } from "./channel.js";
export { checkChannel } from "./check.js";
export type { Channel, CheckedUpdate } from "./check.js";
export { publishUpdate } from "./publish.js";
export type { PublishedUpdate, Update } from "./publish.js";
export { createKeyPair, readPublicKey } from "./sign.js";
export type { KeyPair } from "./sign.js";

/** The absolute path of the QML folder. Copy it into an app as `ota`. */
export const qmlFolder: string = fileURLToPath(new URL("../qml", import.meta.url));
