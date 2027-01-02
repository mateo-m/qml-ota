import { infiniteQueryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";

export const logKeys = {
  all: ["log"] as const,
  organization: (slug: string) => [...logKeys.all, "organization", slug] as const,
  account: () => [...logKeys.all, "account"] as const,
  server: () => [...logKeys.all, "server"] as const,
};

const readOrganizationLog = (slug: string, before: number | null) =>
  readAnswer(api.organizations({ slug }).log.get({ query: before === null ? {} : { before } }));

const readAccountLog = (before: number | null) =>
  readAnswer(api.account.log.get({ query: before === null ? {} : { before } }));

const readServerLog = (before: number | null) => readAnswer(api.log.get({ query: before === null ? {} : { before } }));

export type Entry = Awaited<ReturnType<typeof readOrganizationLog>>["entries"][number];

export const organizationLogQuery = ({ slug }: { readonly slug: string }) =>
  infiniteQueryOptions({
    queryKey: logKeys.organization(slug),
    queryFn: ({ pageParam }) => readOrganizationLog(slug, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: ({ next }) => next,
  });

export const accountLogQuery = infiniteQueryOptions({
  queryKey: logKeys.account(),
  queryFn: ({ pageParam }) => readAccountLog(pageParam),
  initialPageParam: null as number | null,
  getNextPageParam: ({ next }) => next,
});

/** What server admins did to accounts and organizations. */
export const serverLogQuery = infiniteQueryOptions({
  queryKey: logKeys.server(),
  queryFn: ({ pageParam }) => readServerLog(pageParam),
  initialPageParam: null as number | null,
  getNextPageParam: ({ next }) => next,
});
