<script lang="ts">
  import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/svelte-query";

  import { Failure } from "./api.ts";
  import Page from "./Page.svelte";
  import { createForget, refreshSession } from "./session.ts";

  const MOST_TRIES = 3;

  /** The session ended, or the person lost their place or their role. */
  const isRefused = (error: Error) => error instanceof Failure && [401, 403, 404].includes(error.status ?? 0);

  // The new session decides what the page shows.
  const onError = (error: Error) => {
    if (isRefused(error)) void refreshSession(client);
  };

  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        // A failed refresh keeps the last answer, but this person must not see it any more.
        if (isRefused(error)) query.setState({ data: undefined });
        onError(error);
      },
      onSuccess: (_data, query) => forget(query),
    }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      // Without this, a button waits without an end and without a word while the device is offline.
      mutations: { networkMode: "always" },
      queries: {
        networkMode: "always",
        refetchOnReconnect: true,
        staleTime: 5000,
        // An answer stays the same when the page asks again, but a lost connection can come back.
        retry: (failures, error) => failures < MOST_TRIES - 1 && error instanceof Failure && error.status === undefined,
      },
    },
  });

  const forget = createForget(() => client);
</script>

<QueryClientProvider {client}>
  <Page />
</QueryClientProvider>
