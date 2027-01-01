import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";
import { sumDevices } from "./format.ts";

const POLL_MS = 60_000;

const WAIT_MS = 10_000;

const channelKeys = {
  all: ["channels"] as const,
  detail: (name: string) => [...channelKeys.all, name] as const,
  icon: (name: string) => [...channelKeys.detail(name), "icon"] as const,
};

const readChannel = (name: string) => readAnswer(api.channels({ name }).get());

export type Channel = Awaited<ReturnType<typeof readChannel>>;

export type Release = Channel["versions"][number];

export const countToday = ({ counts, days }: Channel, version: string, outcome: "opened" | "failed") =>
  counts.find((count) => count.day === days.at(-1) && count.version === version && count.outcome === outcome)
    ?.devices ?? 0;

/** For all versions of a channel. Today is 0. */
export const countDay = ({ counts, days }: Channel, daysAgo: number, outcome: "opened" | "failed") =>
  sumDevices(counts.filter((count) => count.day === days.at(-1 - daysAgo) && count.outcome === outcome));

/** The devices that opened the version that is live now. Today is 0. */
const countLive = ({ counts, days, live }: Channel, daysAgo: number) =>
  counts.find(
    ({ day, version, outcome }) => day === days.at(-1 - daysAgo) && version === live?.version && outcome === "opened",
  )?.devices ?? 0;

export const findUpload = ({ activity }: Channel, { revision }: Release) =>
  activity.find((entry) => entry.action === "uploaded" && entry.revision === revision);

/** The version that was live before this one and is still on the host. */
export const findPrevious = ({ activity, live, versions }: Channel) =>
  activity
    .filter(({ action, revision }) => (action === "live" || action === "changed") && revision !== live?.revision)
    .map((entry) => versions.find(({ revision }) => revision === entry.revision))
    .find((release) => release !== undefined);

/** What the chart shows for some channels together. Their hosts send the same days. */
export const listDays = (channels: readonly Channel[]) =>
  (channels[0]?.days ?? []).map((day, index, { length }) => {
    const sum = (count: (channel: Channel, daysAgo: number) => number) =>
      channels.reduce((total, channel) => total + count(channel, length - 1 - index), 0);
    const live = sum(countLive);

    return {
      day,
      live,
      other: sum((channel, daysAgo) => countDay(channel, daysAgo, "opened")) - live,
      failed: sum((channel, daysAgo) => countDay(channel, daysAgo, "failed")),
    };
  });

/** Whether some devices of this channel can have a public key, and then open only signed versions. */
export const hasSigned = ({ versions }: Channel) => versions.some(({ isSigned }) => isSigned);

export const getNextVersion = (version: string) =>
  version.replace(/\d+$/, (last) => String(Math.min(99_999, Number(last) + 1)));

export const channelQuery = (name: string) =>
  queryOptions({
    queryKey: channelKeys.detail(name),
    queryFn: () => readChannel(name),
    // Devices report to the server, a publisher can write to the storage, and a host such as GitHub Pages serves new files
    // late. Nothing tells the page about it, so the page has to ask.
    refetchInterval: ({ state }) => {
      if (!state.data) return false;

      return state.data.served.status === "same" ? POLL_MS : WAIT_MS;
    },
  });

/** The address of the icon when the browser can show it. */
const loadIcon = (name: string) =>
  new Promise<string | null>((resolve) => {
    const image = new Image();
    // The browser keeps an answer for some minutes, and a new version can have another icon.
    const address = `/api/channels/${name}/icon?at=${Date.now()}`;

    image.onload = () => resolve(address);
    image.onerror = () => resolve(null);
    image.src = address;
  });

export const iconQuery = (name: string) =>
  queryOptions({
    queryKey: channelKeys.icon(name),
    queryFn: () => loadIcon(name),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Also refreshes the icon, because its key starts with the key of the channel. */
const refresh = (client: QueryClient, name: string) => client.invalidateQueries({ queryKey: channelKeys.detail(name) });

export const makeLiveMutation = (name: string) =>
  mutationOptions({
    mutationFn: (revision: string) => readAnswer(api.channels({ name }).live.put({ revision })),
    onSuccess: (_data, _revision, _result, { client }) => refresh(client, name),
    // Another person can be the reason, and then the page shows an old live version.
    onError: (_error, _revision, _result, { client }) => void refresh(client, name),
  });

export const turnOffMutation = (name: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.channels({ name }).live.delete()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });

export const uploadMutation = (name: string) =>
  mutationOptions({
    mutationFn: (values: { version: string; paths: string[]; files: File[] }) =>
      readAnswer(api.channels({ name }).versions.post(values)),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });
