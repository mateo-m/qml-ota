<!-- The page after the way back from the provider of an organization. -->
<script lang="ts">
  import { onMount } from "svelte";

  import Centered from "./Centered.svelte";
  import CodeForm from "./CodeForm.svelte";
  import LinkAccount from "./LinkAccount.svelte";
  import Loading from "./Loading.svelte";
  import { loadPlace } from "./place.svelte.ts";
  import { takeReturn } from "./sso.ts";

  type Props = { answer: string };

  const { answer }: Props = $props();

  const PROBLEMS: Partial<Record<string, string>> = {
    refused: "Your provider did not let you in. Try again, or ask an admin of your organization.",
    setup:
      "Your provider did not accept the dashboard. Ask an owner of your organization to check the client ID and the client secret.",
    expired: "This took too long. Go back and sign in again.",
    email:
      "Your provider did not send a verified email address of your organization. Ask an owner of your organization.",
    removed: "An admin removed you from this organization. Ask them for a new invitation.",
    blocked: "This account is blocked. Ask an admin of the server.",
  };

  const goBack = () => loadPlace(takeReturn());

  onMount(() => {
    if (answer === "done") goBack();
  });
</script>

{#if answer === "done"}
  <Loading />
{:else if answer === "code"}
  <Centered title="Sign in"><CodeForm onsuccess={goBack} onback={goBack} /></Centered>
{:else if answer === "confirm"}
  <LinkAccount />
{:else}
  <Centered title="You are not signed in">
    <p>{PROBLEMS[answer] ?? "Your provider does not answer as it should. Try again later."}</p>
    <button class="button" type="button" onclick={goBack}>Go back</button>
  </Centered>
{/if}
