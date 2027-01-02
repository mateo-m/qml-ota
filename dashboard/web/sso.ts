import { mutationOptions, type QueryClient, queryOptions } from "@tanstack/svelte-query";

import { api, Failure, NO_ANSWER, readAnswer } from "./api.ts";
import { auth, readAuthAnswer } from "./auth.ts";
import { logKeys } from "./log.ts";
import { refreshSession } from "./session.ts";

const ssoKeys = {
  all: ["sso"] as const,
  organization: (slug: string) => [...ssoKeys.all, "organization", slug] as const,
  link: () => [...ssoKeys.all, "link"] as const,
};

const readSettings = (slug: string) => readAnswer(api.organizations({ slug }).sso.get());

export type SsoSettings = Awaited<ReturnType<typeof readSettings>>;

export type Connection = NonNullable<SsoSettings["connection"]>;

export const ssoQuery = (slug: string) =>
  queryOptions({ queryKey: ssoKeys.organization(slug), queryFn: () => readSettings(slug) });

const refresh = (client: QueryClient, slug: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: ssoKeys.organization(slug) }),
    client.invalidateQueries({ queryKey: logKeys.organization(slug) }),
  ]);

type Values = { issuer: string; clientId: string; clientSecret?: string; domain: string; role: string };

export const saveSsoMutation = (slug: string) =>
  mutationOptions({
    mutationFn: (values: Values) => readAnswer(api.organizations({ slug }).sso.put(values)),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
    // Someone else can have changed the settings, and then the page must not show the old ones.
    onError: (_error, _values, _result, { client }) => void refresh(client, slug),
  });

export const proveDomainMutation = (slug: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.organizations({ slug }).sso.proof.post()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
    // Someone else can have changed the settings, and then the page must not show the old ones.
    onError: (_error, _values, _result, { client }) => void refresh(client, slug),
  });

export const requireSsoMutation = (slug: string) =>
  mutationOptions({
    mutationFn: (isRequired: boolean) => readAnswer(api.organizations({ slug }).sso.required.put({ isRequired })),
    onSuccess: (_data, _isRequired, _result, { client }) => refresh(client, slug),
  });

export const removeSsoMutation = (slug: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.organizations({ slug }).sso.delete()),
    onSuccess: (_data, _values, _result, { client }) => refresh(client, slug),
  });

const RETURN = "sso-return";

/** Where the person was before they went to their provider. */
export const takeReturn = () => {
  const address = sessionStorage.getItem(RETURN);

  sessionStorage.removeItem(RETURN);

  return address ?? "/";
};

/** Sends the person to the sign-in page of their organization. */
export const startSsoMutation = mutationOptions({
  mutationFn: async (email: string) => {
    const answer = await readAuthAnswer(
      auth.$fetch<{ url: string }>("/sso/start", { method: "POST", body: { email } }),
    );

    if (answer === null) throw new Failure(NO_ANSWER);
    // An invitation ends with the sign-in, so there is no way back to it.
    if (location.search.includes("invitation=")) sessionStorage.removeItem(RETURN);
    else sessionStorage.setItem(RETURN, `${location.pathname}${location.search}`);
    location.assign(answer.url);
  },
});

/** The account that waits for the word of its person, or `null` when that took too long. */
export const ssoLinkQuery = queryOptions({
  queryKey: ssoKeys.link(),
  queryFn: () => readAuthAnswer(auth.$fetch<{ organization: string; email: string } | null>("/sso/link")),
  staleTime: Number.POSITIVE_INFINITY,
});

export const confirmLinkMutation = mutationOptions({
  mutationFn: () => readAuthAnswer(auth.$fetch<{ slug: string }>("/sso/link", { method: "POST", body: {} })),
  onSuccess: (_data, _values, _result, { client }) => refreshSession(client),
});

export const cancelLinkMutation = mutationOptions({
  mutationFn: () => readAuthAnswer(auth.$fetch("/sso/cancel", { method: "POST", body: {} })),
});
