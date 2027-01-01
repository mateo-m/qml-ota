import { pad } from "./pad.mjs";

export const format = (hours, minutes) => [hours, minutes].map(pad).join(":");
