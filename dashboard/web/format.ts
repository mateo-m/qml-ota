import type { Channel } from "./channel.ts";

const number = new Intl.NumberFormat("en");

const share = new Intl.NumberFormat("en", { style: "percent" });

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });

const time = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

const ago = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

const DAY = 86_400_000;

const list = new Intl.ListFormat("en");

export const formatNumber = (value: number) => number.format(value);

/** Rounded down, because "100%" must not hide the last devices. */
export const formatShare = (part: number, whole: number) => share.format(Math.floor((part * 100) / whole) / 100);

export const formatDevices = (devices: number) => (devices === 1 ? "1 device" : `${formatNumber(devices)} devices`);

export const formatPeople = (people: number) => (people === 1 ? "1 person" : `${formatNumber(people)} people`);

export const formatChannels = (channels: number) => {
  if (channels === 0) return "No channels";

  return channels === 1 ? "1 channel" : `${formatNumber(channels)} channels`;
};

export const formatFiles = (files: number) => (files === 1 ? "1 file" : `${formatNumber(files)} files`);

/** From a UTC date such as `2026-01-31`. */
export const formatDay = (text: string) => day.format(new Date(text));

export const formatDate = (at: number) => date.format(at);

const exactTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "medium" });

const clock = new Intl.DateTimeFormat("en", { timeStyle: "short" });

export const formatTime = (at: number) => time.format(at);

/** The midnights between a time and now. A day can have 23 or 25 hours, so the division leaves a rest. */
const countDays = (at: number) =>
  Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);

/** "2 hours ago", and the date when it is more than a week ago. */
export const formatAgo = (at: number) => {
  const minutes = Math.floor((Date.now() - at) / 60_000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return ago.format(-minutes, "minute");
  if (minutes < 24 * 60) return ago.format(-Math.floor(minutes / 60), "hour");

  const days = countDays(at);

  return days > 7 ? date.format(at) : ago.format(-days, "day");
};

export const formatExactTime = (at: number) => exactTime.format(at);

/** The time of a day, such as "2:05 PM". */
export const formatClock = (at: number) => clock.format(at);

/** "Today", "Yesterday", or the date. */
export const formatLogDay = (at: number) => {
  const days = countDays(at);

  if (days === 0) return "Today";

  return days === 1 ? "Yesterday" : date.format(at);
};

export const formatList = (items: readonly string[]) => list.format(items);

// A role of an organization can have any name, also one that every object has, such as "constructor".
const BUILT_IN_NAMES = new Map([
  ["owner", "Owner"],
  ["admin", "Admin"],
  ["member", "Member"],
]);

/** The roles that people make have the name that they typed. */
export const getRoleName = (name: string) => BUILT_IN_NAMES.get(name) ?? name;

export const sumDevices = (counts: Channel["counts"]) => counts.reduce((sum, { devices }) => sum + devices, 0);
