<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import { WRITE } from "../../src/access.js";
  import { appQuery, decideMutation, describeTarget } from "./apps.ts";
  import Centered from "./Centered.svelte";
  import ConnectForm from "./ConnectForm.svelte";
  import ConnectGate from "./ConnectGate.svelte";
  import Fact from "./Fact.svelte";
  import Loading from "./Loading.svelte";
  import Problem from "./Problem.svelte";

  type Props = {
    clientId: string;
    /** Where the app waits for the answer. */
    target: string;
    /** What the app asks for. */
    scopes: readonly string[];
  };

  const { clientId, target, scopes }: Props = $props();

  const app = createQuery(() => appQuery(clientId));
  const connect = createMutation(() => decideMutation);
  const refuse = createMutation(() => decideMutation);

  const answer = $derived(connect.data ?? refuse.data);

  const go = (address: string) => location.assign(address);
</script>

{#if app.status === "error"}
  <Centered title="Connect an app">
    <Problem error={app.error} />
    <a class="button" href="/">Open the dashboard</a>
  </Centered>
{:else if app.data === undefined}
  <Loading />
{:else}
  {@const { name } = app.data}
  <ConnectGate {name}>
    {#snippet children(email)}
      {#if answer !== undefined && !/^https?:/.test(answer)}
        <!-- The browser opens an app for such an address, and this page stays. -->
        <Centered title={connect.data === undefined ? "Not connected" : `${name} is connected`}>
          <p role="status">You can close this page and go back to the app.</p>
          <a class="button" href={answer}>Open the app</a>
        </Centered>
      {:else}
        <ConnectForm
          {name}
          {email}
          origin="Go on only if you started this in the app yourself."
          asksForChanges={scopes.includes(WRITE)}
          connecting={connect}
          refusing={refuse}
          onconnect={(canChange) =>
            connect.mutate(
              { accept: true, scopes: scopes.filter((scope) => scope !== WRITE || canChange) },
              { onSuccess: go },
            )}
          onrefuse={() => refuse.mutate({ accept: false }, { onSuccess: go })}
        >
          <Fact name="Goes back to">{describeTarget(target)}</Fact>
        </ConnectForm>
      {/if}
    {/snippet}
  </ConnectGate>
{/if}
