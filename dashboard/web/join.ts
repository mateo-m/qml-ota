import { mutationOptions, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";

export const joinKeys = {
  all: ["join"] as const,
  setup: (code: string) => [...joinKeys.all, "setup", code] as const,
  invitation: (id: string) => [...joinKeys.all, "invitation", id] as const,
};

// Each link works once, so a second look after the success would only show an error.
const once = { staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false, refetchOnReconnect: false };

export const setupQuery = (code: string) =>
  queryOptions({ queryKey: joinKeys.setup(code), queryFn: () => readAnswer(api.setup({ code }).get()), ...once });

export const invitationQuery = (id: string) =>
  queryOptions({
    queryKey: joinKeys.invitation(id),
    queryFn: () => readAnswer(api.invitations({ id }).get()),
    ...once,
  });

type Person = { name: string; password: string };

export const createFirstMutation = (code: string) =>
  mutationOptions({
    mutationFn: (values: Person & { email: string }) => readAnswer(api.setup({ code }).account.post(values)),
  });

export const createMemberMutation = (id: string) =>
  mutationOptions({
    mutationFn: (values: Person) => readAnswer(api.invitations({ id }).account.post(values)),
  });

export const acceptInvitationMutation = (id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.invitations({ id }).accept.post()),
  });
