<script lang="ts">
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import Centered from "./Centered.svelte";
  import { getRoleName } from "./format.ts";
  import Form from "./Form.svelte";
  import Loading from "./Loading.svelte";
  import { acceptInvitationMutation, createMemberMutation, invitationQuery } from "./join.ts";
  import NewAccount from "./NewAccount.svelte";
  import { getPlace } from "./place.svelte.ts";
  import Problem from "./Problem.svelte";
  import Retry from "./Retry.svelte";
  import { refreshSession, sessionQuery, signOutMutation } from "./session.ts";
  import SignInForm from "./SignInForm.svelte";

  type Props = { id: string };

  const { id }: Props = $props();

  const client = useQueryClient();
  const invitation = createQuery(() => invitationQuery(id));
  const session = createQuery(() => sessionQuery);
  const createMember = createMutation(() => createMemberMutation(id));
  const accept = createMutation(() => acceptInvitationMutation(id));
  const signOut = createMutation(() => signOutMutation);

  const open = async () => {
    await refreshSession(client);
    location.assign(getPlace(invitation.data?.slug ?? ""));
  };
</script>

{#if invitation.status === "error"}
  <Centered title="Join an organization">
    <Problem error={invitation.error} />
    <a class="button" href="/">Open the dashboard</a>
  </Centered>
{:else if session.data === undefined && session.error}
  <Centered title="Join an organization"><Retry query={session} /></Centered>
{:else if invitation.data === undefined || session.data === undefined}
  <Loading />
{:else}
  {const { organization, email, role, hasAccount } = $derived(invitation.data)}
  <Centered title="Join {organization}">
    {#if session.data.status === "signed-out"}
      <p>
        {hasAccount ? "Sign in to join." : "Create an account to join."} Your role is {getRoleName(role)}.
      </p>
      {#if hasAccount}
        <SignInForm {email} />
      {:else}
        <NewAccount
          {email}
          mutation={createMember}
          send={(values) => createMember.mutate(values, { onSuccess: open })}
        />
      {/if}
    {:else if session.data.user.email === email && session.data.user.ssoOrganizationId !== null}
      <Form action="Sign out" sending="Signing out" mutation={signOut} send={() => signOut.mutate()}>
        <p>
          Single sign-on opens only its own organization. Sign out, and then sign in with your password or passkey to
          join {organization}. If you have neither, ask a server admin for a password link.
        </p>
      </Form>
    {:else if session.data.user.email === email}
      <Form
        action="Join {organization}"
        sending="Joining {organization}"
        mutation={accept}
        send={() => accept.mutate(undefined, { onSuccess: open })}
      >
        <p>Your role is {getRoleName(role)}. You stay in your other organizations.</p>
      </Form>
    {:else}
      <Form action="Sign out" sending="Signing out" mutation={signOut} send={() => signOut.mutate()}>
        <p>This invitation is for {email}, and you are signed in as {session.data.user.email}. Sign out to use it.</p>
      </Form>
    {/if}
  </Centered>
{/if}
