<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import { formatCode } from "../../src/access.js";
  import { answerCodeMutation, codeQuery } from "./apps.ts";
  import Centered from "./Centered.svelte";
  import ConnectForm from "./ConnectForm.svelte";
  import Fact from "./Fact.svelte";
  import Loading from "./Loading.svelte";
  import Problem from "./Problem.svelte";

  type Props = {
    /** The code in the link that the agent gave to the person. */
    code: string;
    email: string;
  };

  const { code, email }: Props = $props();

  const request = createQuery(() => codeQuery(code));
  const connect = createMutation(() => answerCodeMutation(code));
  const refuse = createMutation(() => answerCodeMutation(code));
</script>

{#if connect.status === "success"}
  <Centered title="{connect.data} is connected">
    <p role="status">You can close this page and go back to your agent.</p>
  </Centered>
{:else if refuse.status === "success"}
  <Centered title="Not connected"><p role="status">You can close this page.</p></Centered>
{:else if request.status === "error"}
  <Centered title="Connect an app">
    <Problem error={request.error} />
    <a class="button" href="/">Open the dashboard</a>
  </Centered>
{:else if request.data === undefined}
  <Loading />
{:else}
  {@const { name, canChange } = request.data}
  <ConnectForm
    {name}
    {email}
    origin="Go on only if your agent just gave you this link, and shows the same code."
    asksForChanges={canChange}
    connecting={connect}
    refusing={refuse}
    onconnect={(canChange) => connect.mutate({ name, access: canChange ? "change" : "read" })}
    onrefuse={() => refuse.mutate({ name, access: "none" })}
  >
    <Fact name="Code">{formatCode(code)}</Fact>
  </ConnectForm>
{/if}
