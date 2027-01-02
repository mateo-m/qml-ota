import { mutationOptions, queryOptions } from "@tanstack/svelte-query";

import { api, Failure, NO_ANSWER, readAnswer } from "./api.ts";
import { auth, readAuthAnswer } from "./auth.ts";

const appKeys = {
  all: ["apps"] as const,
  list: () => [...appKeys.all, "list"] as const,
  request: (clientId: string) => [...appKeys.all, "request", clientId] as const,
  code: (code: string) => [...appKeys.all, "code", code] as const,
};

const readApps = () => readAnswer(api.apps.get());

export type App = Awaited<ReturnType<typeof readApps>>[number];

export const appsQuery = queryOptions({ queryKey: appKeys.list(), queryFn: readApps });

/** The app that asks for access. It does not work for the person yet. */
export const appQuery = (clientId: string) =>
  queryOptions({
    queryKey: appKeys.request(clientId),
    queryFn: () => readAnswer(api.apps({ id: clientId }).get()),
  });

export const disconnectAppMutation = (id: string) =>
  mutationOptions({
    mutationFn: () => readAnswer(api.apps({ id }).delete()),
    onSuccess: (_data, _values, _result, { client }) => client.invalidateQueries({ queryKey: appKeys.list() }),
  });

type Decision = { accept: false } | { accept: true; scopes: readonly string[] };

/** Gives the address that takes the person back to the app, also when they say no. */
export const decideMutation = mutationOptions({
  mutationFn: async (decision: Decision) => {
    const answer = await readAuthAnswer(
      auth.$fetch<{ url: string }>("/oauth2/consent", {
        method: "POST",
        body: {
          accept: decision.accept,
          ...(decision.accept && { scope: decision.scopes.join(" ") }),
          // The server signed the whole address of this page.
          oauth_query: location.search.slice(1),
        },
      }),
    );

    if (answer === null) throw new Failure(NO_ANSWER);

    return answer.url;
  },
});

/** The app on another computer that gave the person a link with this code. */
export const codeQuery = (code: string) =>
  queryOptions({ queryKey: appKeys.code(code), queryFn: () => readAnswer(api.codes({ code }).get()) });

type Answer = { readonly name: string; readonly access: "change" | "read" | "none" };

/** Gives the name back, because the server forgets the code. */
export const answerCodeMutation = (code: string) =>
  mutationOptions({
    mutationFn: async ({ name, access }: Answer) => {
      await readAnswer(api.codes({ code }).post({ access }));

      return name;
    },
  });

/** What the person lets the app do. */
export const describeAccess = (canChange: boolean) =>
  canChange ? "Look at and change channels" : "Only look at channels";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Where the person goes after the decision. The name of an app can be false, and this address cannot. */
export const describeTarget = (address: string) => {
  const url = URL.parse(address);

  if (url === null) return address;
  if (url.protocol !== "http:" && url.protocol !== "https:") return `The app for ${url.protocol}// links`;

  return LOCAL.has(url.hostname) ? "An app on this computer" : url.host;
};
