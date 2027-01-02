import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";
import { type Folder, refuseSecrets } from "./folder.ts";
import { formatAgo, sumDevices } from "./format.ts";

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

export type TestDevice = Channel["devices"][number];

export type { Explanation as DeviceExplanation } from "../../src/explain.js";

export const countToday = ({ counts, days }: Channel, version: string, outcome: "opened" | "failed") =>
  counts.find((count) => count.day === days.at(-1) && count.version === version && count.outcome === outcome)
    ?.devices ?? 0;

/** For all versions of a channel. */
export const countDay = ({ counts }: Channel, day: string | undefined, outcome: "opened" | "failed") =>
  sumDevices(counts.filter((count) => count.day === day && count.outcome === outcome));

/** The devices that opened the version that is live now. */
const countLive = ({ counts, live }: Channel, day: string) =>
  counts.find((count) => count.day === day && count.version === live?.version && count.outcome === "opened")?.devices ??
  0;

/** The same files can come back under another version. */
export const isLive = ({ live }: Channel, { version, revision }: Release) =>
  revision === live?.revision && version === live.version;

export const findUpload = ({ activity }: Channel, { revision }: Release) =>
  activity.find((entry) => entry.action === "uploaded" && entry.revision === revision);

export const describeUpload = (channel: Channel, release: Release) => {
  const upload = findUpload(channel, release);

  return upload && `Uploaded ${formatAgo(upload.at)}${upload.person ? ` by ${upload.person}` : ""}`;
};

/** Who gets the version, in one or two words. */
export const getStatus = (channel: Channel, release: Release) => {
  if (isLive(channel, release)) return "Live";

  return channel.rollout?.revision === release.revision ? `Live for ${channel.rollout.share}%` : null;
};

export const describeRelease = (channel: Channel, release: Release) =>
  getStatus(channel, release) ?? describeUpload(channel, release) ?? "Not live";

/** What a test device gets: a version, or the updates of another channel. */
export const getTargetName = ({ others }: Channel, device: TestDevice) =>
  "channel" in device
    ? `Updates of ${others.find(({ address }) => address === device.channel)?.name ?? device.channel}`
    : device.version;

/** The version that was live before this one and is still on the host. */
export const findPrevious = ({ activity, live, versions }: Channel) =>
  activity
    .filter(({ action, revision }) => (action === "live" || action === "changed") && revision !== live?.revision)
    .map((entry) => versions.find(({ revision }) => revision === entry.revision))
    .find((release) => release !== undefined);

/** What the chart shows for some channels together. */
export const listDays = (channels: readonly Channel[]) =>
  (channels[0]?.days ?? []).map((day) => {
    const sum = (count: (channel: Channel, day: string) => number) =>
      channels.reduce((total, channel) => total + count(channel, day), 0);
    const live = sum(countLive);

    return {
      day,
      live,
      other: sum((channel, day) => countDay(channel, day, "opened")) - live,
      failed: sum((channel, day) => countDay(channel, day, "failed")),
    };
  });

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
    mutationFn: (values: { revision: string; share: number }) => readAnswer(api.channels({ name }).live.put(values)),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
    // Another person can be the reason, and then the page shows an old live version.
    onError: (_error, _values, _result, { client }) => void refresh(client, name),
  });

export const stopRolloutMutation = (name: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.channels({ name }).rollout.delete()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });

type DeviceValues = {
  readonly code: string;
  readonly name: string;
  /** Without one, the device keeps what it gets. */
  readonly target?: { readonly revision: string } | { readonly channel: string };
};

export const saveDeviceMutation = (name: string) =>
  mutationOptions({
    mutationFn: ({ code, ...values }: DeviceValues) => readAnswer(api.channels({ name }).devices({ code }).put(values)),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });

export const removeDeviceMutation = (name: string) =>
  mutationOptions({
    mutationFn: (code: string) => readAnswer(api.channels({ name }).devices({ code }).delete()),
    onSuccess: (_data, _code, _result, { client }) => refresh(client, name),
  });

type DeviceFacts = Parameters<ReturnType<typeof api.channels>["explanation"]["post"]>[0];

export const checkDeviceMutation = (name: string) =>
  mutationOptions({
    mutationFn: (facts: DeviceFacts) => readAnswer(api.channels({ name }).explanation.post(facts)),
  });

export const turnOffMutation = (name: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.channels({ name }).live.delete()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });

export const uploadMutation = (name: string) =>
  mutationOptions({
    mutationFn: async ({ version, folder }: { version: string; folder: Folder }) => {
      await refuseSecrets(folder);

      return readAnswer(
        api.channels({ name }).versions.post({
          version,
          paths: folder.items.map(({ path }) => path),
          files: folder.items.map(({ file }) => file),
        }),
      );
    },
    onSuccess: (_data, _values, _result, { client }) => refresh(client, name),
  });
