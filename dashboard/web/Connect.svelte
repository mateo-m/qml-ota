<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import { READ, WRITE } from "../shared/scopes.ts";
  import { appQuery, decideMutation, describeAccess, describeTarget } from "./apps.ts";
  import Centered from "./Centered.svelte";
  import ChoiceField from "./ChoiceField.svelte";
  import Fact from "./Fact.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Loading from "./Loading.svelte";
  import Problem from "./Problem.svelte";
  import Retry from "./Retry.svelte";
  import { sessionQuery, signOutMutation } from "./session.ts";
  import SignIn from "./SignIn.svelte";
  import SignInForm from "./SignInForm.svelte";

  type Props = {
    clientId: string;
    /** Where the app waits for the answer. */
    target: string;
    /** What the app asks for. */
    scopes: readonly string[];
  };

  const { clientId, target, scopes }: Props = $props();

  const app = createQuery(() => appQuery(clientId));
  const session = createQuery(() => sessionQuery);
  const connect = createMutation(() => decideMutation);
  const refuse = createMutation(() => decideMutation);
  const signOut = createMutation(() => signOutMutation);

  const answer = $derived(connect.data ?? refuse.data);

  const go = (address: string) => location.assign(address);
</script>

{#if app.status === "error"}
  <Centered title="Connect an app">
    <Problem error={app.error} />
    <a class="button" href="/">Open the dashboard</a>
  </Centered>
{:else if session.data === undefined && session.error}
  <Centered title="Connect an app"><Retry query={session} /></Centered>
{:else if app.data === undefined || session.data === undefined}
  <Loading />
{:else if session.data.status === "signed-out"}
  {#if session.data.isNew}
    <SignIn isNew />
  {:else}
    <Centered title="Connect {app.data.name}">
      <p>Sign in to connect this app.</p>
      <SignInForm />
    </Centered>
  {/if}
{:else if answer !== undefined && !/^https?:/.test(answer)}
  <!-- The browser opens an app for such an address, and this page stays. -->
  <Centered title={connect.data === undefined ? "Not connected" : `${app.data.name} is connected`}>
    <p role="status">You can close this page and go back to the app.</p>
    <a class="button" href={answer}>Open the app</a>
  </Centered>
{:else}
  <Centered title="Connect {app.data.name}?">
    <p>It works with your rights until you disconnect it. Go on only if you started this in the app yourself.</p>
    <dl>
      <Fact name="Your account">{session.data.user.email}</Fact>
      <Fact name="Goes back to">{describeTarget(target)}</Fact>
    </dl>
    <Form
      action="Connect"
      sending="Connecting"
      mutation={connect}
      send={(values) =>
        connect.mutate(
          {
            accept: true,
            scopes: scopes.filter((scope) => scope !== WRITE || getText(values, "access") === WRITE),
          },
          { onSuccess: go },
        )}
    >
      {#if scopes.includes(WRITE)}
        <ChoiceField
          label="What it can do"
          name="access"
          value={WRITE}
          choices={[
            {
              value: WRITE,
              name: describeAccess(true),
              hint: "It uploads versions, makes them live and turns off updates, as far as your role can.",
            },
            { value: READ, name: describeAccess(false), hint: "It sees versions, devices and activity." },
          ]}
        />
      {:else}
        <p>It can only look at your channels.</p>
      {/if}
    </Form>
    <button
      class="button"
      type="button"
      aria-disabled={refuse.status === "pending"}
      onclick={() => refuse.status === "pending" || refuse.mutate({ accept: false }, { onSuccess: go })}
    >
      Cancel
    </button>
    {#if refuse.status === "error"}<Problem error={refuse.error} />{/if}
    <button class="text-button small" type="button" onclick={() => signOut.mutate()}>Use another account</button>
    {#if signOut.status === "error"}<Problem error={signOut.error} />{/if}
  </Centered>
{/if}

<style>
  .button {
    min-block-size: calc(var(--control) + 0.25rem);
  }

  .text-button {
    justify-self: center;
    margin-block: -0.5rem;
  }
</style>
