<script lang="ts">
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import Centered from "./Centered.svelte";
  import { createFirstMutation, setupQuery } from "./join.ts";
  import Loading from "./Loading.svelte";
  import NewAccount from "./NewAccount.svelte";
  import Problem from "./Problem.svelte";
  import { refreshSession } from "./session.ts";

  type Props = { code: string };

  const { code }: Props = $props();

  const client = useQueryClient();
  const setup = createQuery(() => setupQuery(code));
  const createFirst = createMutation(() => createFirstMutation(code));

  const open = async () => {
    await refreshSession(client);
    location.assign("/");
  };
</script>

{#if setup.status === "error"}
  <Centered title="Set up the dashboard">
    <Problem error={setup.error} />
    <a class="button" href="/">Open the dashboard</a>
  </Centered>
{:else if setup.status === "pending"}
  <Loading />
{:else}
  <Centered title="Set up the dashboard">
    <p>Create the first account. It manages this server, and it can invite other people.</p>
    <NewAccount mutation={createFirst} send={(values) => createFirst.mutate(values, { onSuccess: open })} />
  </Centered>
{/if}
