import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import type { Ability } from "../shared/permissions.ts";
import { api, readAnswer } from "./api.ts";
import { logKeys } from "./log.ts";
import { refreshSession } from "./session.ts";

export const peopleKeys = {
  all: ["people"] as const,
  detail: (organization: string) => [...peopleKeys.all, organization] as const,
};

const readPeople = (organization: string) => readAnswer(api.organizations({ slug: organization }).people.get());

export type People = Awaited<ReturnType<typeof readPeople>>;

export type Member = People["members"][number];

export type Invitation = People["invitations"][number];

/** A role in the list of an organization. The three that every organization has carry no id. */
export type ListedRole = People["roles"][number];

export type Organization = { readonly slug: string; readonly name: string };

export const peopleQuery = ({ slug }: Pick<Organization, "slug">) =>
  queryOptions({ queryKey: peopleKeys.detail(slug), queryFn: () => readPeople(slug) });

// The roles are in the session too, and the person on the page can change their own.
const refresh = (client: QueryClient, { slug }: Organization) =>
  Promise.all([
    client.invalidateQueries({ queryKey: peopleKeys.detail(slug) }),
    client.invalidateQueries({ queryKey: logKeys.organization(slug) }),
    refreshSession(client),
  ]);

export const getInvitationLink = (id: string) => `${location.origin}/?invitation=${id}`;

export const describeInvitationLink = (email: string) =>
  `Anyone with this link can join as ${email}, so send it only to them. It works once.`;

export const inviteMutation = (organization: Organization) =>
  mutationOptions({
    mutationFn: (values: { email: string; role: string }) =>
      readAnswer(api.organizations({ slug: organization.slug }).invitations.post(values)),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, organization),
  });

export const cancelInvitationMutation = (organization: Organization) =>
  mutationOptions({
    mutationFn: (id: string) => readAnswer(api.organizations({ slug: organization.slug }).invitations({ id }).delete()),
    onSuccess: (_data, _id, _result, { client }) => refresh(client, organization),
  });

export const changeRoleMutation = (organization: Organization) =>
  mutationOptions({
    mutationFn: ({ id, role }: { id: string; role: string }) =>
      readAnswer(api.organizations({ slug: organization.slug }).members({ id }).role.put({ role })),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, organization),
  });

export const removeMemberMutation = (organization: Organization) =>
  mutationOptions({
    mutationFn: (id: string) => readAnswer(api.organizations({ slug: organization.slug }).members({ id }).delete()),
    onSuccess: (_data, _id, _result, { client }) => refresh(client, organization),
  });

type RoleValues = { name: string; abilities: Ability[] };

/** Makes a new role, or changes the one with this id. */
export const saveRoleMutation = (organization: Organization, id: string | null) =>
  mutationOptions({
    mutationFn: (values: RoleValues) => {
      const { roles } = api.organizations({ slug: organization.slug });

      return id === null ? readAnswer(roles.post(values)) : readAnswer(roles({ id }).put(values));
    },
    onSuccess: (_data, _values, _result, { client }) => refresh(client, organization),
  });

export const deleteRoleMutation = (organization: Organization) =>
  mutationOptions({
    mutationFn: (id: string) => readAnswer(api.organizations({ slug: organization.slug }).roles({ id }).delete()),
    onSuccess: (_data, _id, _result, { client }) => refresh(client, organization),
  });
