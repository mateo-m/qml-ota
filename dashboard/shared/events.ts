/** What a webhook can tell about. This is the only list of them, with the name that a person reads. */
export const EVENTS = {
  "version.uploaded": "Version uploaded",
  "version.live": "Version made live",
  "updates.off": "Updates turned off",
  "channel.changed": "Channel changed outside the dashboard",
  "version.failed": "Version failed on a device",
} as const;

export type WebhookEvent = keyof typeof EVENTS;

export const isWebhookEvent = (name: string): name is WebhookEvent => Object.hasOwn(EVENTS, name);

export const WEBHOOK_EVENTS = Object.keys(EVENTS) as [WebhookEvent, ...WebhookEvent[]];

/** A person sends a test by hand, so nobody chooses it. */
export type DeliveredEvent = WebhookEvent | "test";
