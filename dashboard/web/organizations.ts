import { mutationOptions, queryOptions } from "@tanstack/svelte-query";

import { api, readAnswer } from "./api.ts";
import type { Organization } from "./people.ts";

const ORGANIZATIONS = ["organizations"] as const;

/** All organizations of the server, for a server admin. */
export const organizationsQuery = queryOptions({
  queryKey: ORGANIZATIONS,
  queryFn: () => readAnswer(api.organizations.get()),
});

// The name of an organization is on nearly every page.
export const createOrganizationMutation = mutationOptions({
  mutationFn: (name: string) => readAnswer(api.organizations.post({ name })),
  onSuccess: (_data, _name, _result, { client }) => client.invalidateQueries(),
});

export const renameOrganizationMutation = ({ slug }: Organization) =>
  mutationOptions({
    mutationFn: (name: string) => readAnswer(api.organizations({ slug }).put({ name })),
    onSuccess: (_data, _name, _result, { client }) => client.invalidateQueries(),
  });

export const deleteOrganizationMutation = ({ slug }: Organization) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.organizations({ slug }).delete()),
    onSuccess: (_data, _values, _result, { client }) => {
      // First, because the page of an organization that is gone would become the page of another one.
      location.assign("/?page=organizations");

      return client.invalidateQueries();
    },
  });
