import { fileURLToPath } from "node:url";

export { isChannel } from "./channel.js";
export { publishUpdate } from "./publish.js";
export type { PublishedUpdate, Update } from "./publish.js";

/** The absolute path of the QML folder. Copy it into an app as `ota`. */
export const qmlFolder: string = fileURLToPath(new URL("../qml", import.meta.url));
