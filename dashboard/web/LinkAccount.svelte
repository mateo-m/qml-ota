<!-- Someone signed in at their provider, and the email address already has an account here. Its own person decides. -->
<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import Centered from "./Centered.svelte";
  import Form from "./Form.svelte";
  import Loading from "./Loading.svelte";
  import { getPlace, loadPlace } from "./place.svelte.ts";
  import Problem from "./Problem.svelte";
  import Retry from "./Retry.svelte";
  import { sessionQuery, signOutMutation } from "./session.ts";
  import SignInForm from "./SignInForm.svelte";
  import { cancelLinkMutation, confirmLinkMutation, ssoLinkQuery, takeReturn } from "./sso.ts";

  const link = createQuery(() => ssoLinkQuery);
  const session = createQuery(() => sessionQuery);
  const confirm = createMutation(() => confirmLinkMutation);
  const cancel = createMutation(() => cancelLinkMutation);
  const signOut = createMutation(() => signOutMutation);

  const refuse = () =>
    cancel.status === "pending" || cancel.mutate(undefined, { onSuccess: () => loadPlace(takeReturn()) });
</script>

{#if link.data === undefined && link.error}
  <Centered title="Connect your account"><Retry query={link} /></Centered>
{:else if session.data === undefined && session.error}
  <Centered title="Connect your account"><Retry query={session} /></Centered>
{:else if link.data === undefined || session.data === undefined}
  <Loading />
{:else if link.data === null}
  <Centered title="You are not signed in">
    <p>This took too long. Go back and sign in again.</p>
    <a class="button" href="/">Go back</a>
  </Centered>
{:else}
  {const { organization, email } = $derived(link.data)}
  {const user = $derived(session.data.status === "signed-in" ? session.data.user : null)}
  <Centered title="Connect your account">
    {#if user === null}
      <p>You already have an account. Sign in the way you did before, to connect it to {organization}.</p>
      <SignInForm {email} hasSso={false} />
    {:else if user.email === email && user.ssoOrganizationId === null}
      <Form
        action="Connect account"
        sending="Connecting account"
        mutation={confirm}
        send={() =>
          confirm.mutate(undefined, { onSuccess: (answer) => loadPlace(takeReturn(getPlace(answer?.slug ?? ""))) })}
      >
        <p>
          The provider of {organization} can then sign you in to this account. That way in opens only {organization}.
        </p>
      </Form>
    {:else}
      <Form action="Sign out" sending="Signing out" mutation={signOut} send={() => signOut.mutate()}>
        <p>You are signed in as {user.email}. Sign out, and then sign in as {email} the way you did before.</p>
      </Form>
    {/if}
    <button class="text-button small" type="button" aria-disabled={cancel.status === "pending"} onclick={refuse}>
      Not now
    </button>
    {#if cancel.status === "error"}<Problem error={cancel.error} />{/if}
  </Centered>
{/if}

<style>
  .text-button {
    justify-self: center;
  }
</style>
