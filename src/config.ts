import { z } from "zod";

import { isChannel } from "./channel.js";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** A folder in a storage, without a slash at the start or the end. */
const PATH = /^[^/](.*[^/])?$/;

const text = z.string().min(1);

const storage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("folder"),
    /** The folder that the web server serves at the address of the channel. */
    path: text,
  }),
  z.object({ type: z.literal("s3"), bucket: text, path: z.string().regex(PATH) }),
  z.object({
    type: z.literal("github"),
    repository: z.string().regex(/^[^/]+\/[^/]+$/),
    branch: z.exactOptional(text),
    path: z.string().regex(PATH),
  }),
]);

const channels = z
  .array(
    z.object({
      /** The name in the addresses of the dashboard, and for an agent. */
      name: z.string().regex(SLUG),
      /** In the dashboard, only the members of this organization see the channel. */
      organization: z.exactOptional(z.string().regex(SLUG)),
      id: text,
      address: text,
      entry: z.exactOptional(text),
      storage,
    }),
  )
  .min(1);

export type ChannelConfig = z.infer<typeof channels>[number];

export type StorageConfig = ChannelConfig["storage"];

const parseJson = (text: string, source: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${source} is not valid JSON`);
  }
};

/** Reads a list of channels. It throws with the place of the first mistake in the source, for example `CHANNELS`. */
export const readChannels = (text: string, source: string): readonly ChannelConfig[] => {
  const { data, error } = channels.safeParse(parseJson(text, source));

  if (error) {
    const [mistake] = error.issues;

    throw new Error(`${source} is not correct at /${mistake?.path.join("/")}: ${mistake?.message}`);
  }

  const names = data.map(({ name }) => name);
  const wrongAddress = data.find(({ address }) => !isChannel(address));

  if (wrongAddress) throw new Error(`No launcher accepts the address of ${wrongAddress.name}: ${wrongAddress.address}`);
  if (new Set(names).size !== names.length) throw new Error(`Two channels in ${source} have the same name`);

  return data;
};
