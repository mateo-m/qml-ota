import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import type { WebhookEvent } from "../shared/events.ts";
import { api, Failure, readAnswer } from "./api.ts";
import { logKeys } from "./log.ts";

export const webhookKeys = {
  all: ["webhooks"] as const,
  organization: (slug: string) => [...webhookKeys.all, slug] as const,
  deliveries: (slug: string, id: string) => [...webhookKeys.organization(slug), id] as const,
};

const readWebhooks = (slug: string) => readAnswer(api.organizations({ slug }).webhooks.get());

export type Webhook = Awaited<ReturnType<typeof readWebhooks>>[number];

const open = (slug: string, id: string) => api.organizations({ slug }).webhooks({ id });

const readDeliveries = (slug: string, id: string) => readAnswer(open(slug, id).deliveries.get());

export type Delivery = Awaited<ReturnType<typeof readDeliveries>>[number];

export const webhooksQuery = (slug: string) =>
  queryOptions({ queryKey: webhookKeys.organization(slug), queryFn: () => readWebhooks(slug) });

const WAIT_MS = 5000;

export const deliveriesQuery = (slug: string, id: string) =>
  queryOptions({
    queryKey: webhookKeys.deliveries(slug, id),
    queryFn: () => readDeliveries(slug, id),
    // The server sends in its own time, and it has no way to tell the page.
    refetchInterval: ({ state }) => (state.data?.some(({ status }) => status === "waiting") ? WAIT_MS : false),
  });

const refresh = (client: QueryClient, slug: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: webhookKeys.organization(slug) }),
    client.invalidateQueries({ queryKey: logKeys.organization(slug) }),
  ]);

type Values = { url: string; events: WebhookEvent[] };

const checkEvents = ({ events }: Values) => {
  if (events.length === 0) throw new Failure("Choose at least one event.");
};

/** Answers with the secret, which the server never shows again. */
export const addWebhookMutation = (slug: string) =>
  mutationOptions({
    mutationFn: async (values: Values) => {
      checkEvents(values);

      return readAnswer(api.organizations({ slug }).webhooks.post(values));
    },
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

export const editWebhookMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: async (values: Values) => {
      checkEvents(values);

      return readAnswer(open(slug, id).put(values));
    },
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

export const turnWebhookMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: (isOn: boolean) => readAnswer(open(slug, id).on.put({ isOn })),
    onSuccess: (_data, _isOn, _result, { client }) => refresh(client, slug),
  });

export const replaceSecretMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(open(slug, id).secret.post()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

export const deleteWebhookMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(open(slug, id).delete()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

export const sendTestMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(open(slug, id).deliveries.post()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

export const sendAgainMutation = (slug: string, id: string) =>
  mutationOptions({
    mutationFn: (delivery: string) => readAnswer(open(slug, id).deliveries({ delivery }).post()),
    onSuccess: (_data, _delivery, _result, { client }) => refresh(client, slug),
  });
