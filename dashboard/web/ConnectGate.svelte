<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { Snippet } from "svelte";

  import Centered from "./Centered.svelte";
  import Loading from "./Loading.svelte";
  import Retry from "./Retry.svelte";
  import { sessionQuery } from "./session.ts";
  import SignIn from "./SignIn.svelte";
  import SignInForm from "./SignInForm.svelte";

  type Props = {
    /** The app that wants to connect, or "an app" before the page can say which one. */
    name: string;
    /** What a person sees after they signed in. It gets the email address of their account. */
    children: Snippet<[email: string]>;
  };

  const { name, children }: Props = $props();

  const session = createQuery(() => sessionQuery);
</script>

{#if session.data === undefined && session.error}
  <Centered title="Connect an app"><Retry query={session} /></Centered>
{:else if session.data === undefined}
  <Loading />
{:else if session.data.status === "signed-in"}
  {@render children(session.data.user.email)}
{:else if session.data.isNew}
  <SignIn isNew />
{:else}
  <Centered title="Connect {name}">
    <p>Sign in to connect this app.</p>
    <SignInForm />
  </Centered>
{/if}
