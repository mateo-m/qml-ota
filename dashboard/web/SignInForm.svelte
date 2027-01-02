<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";
  import { onMount } from "svelte";

  import { Failure } from "./api.ts";
  import { hasPasskeys } from "./auth.ts";
  import CodeForm from "./CodeForm.svelte";
  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import EmailField from "./EmailField.svelte";
  import ForgotPassword from "./ForgotPassword.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Icon from "./Icon.svelte";
  import { arrive } from "./motion.ts";
  import Problem from "./Problem.svelte";
  import { passkeySignInMutation, signInMutation } from "./session.ts";
  import { startSsoMutation } from "./sso.ts";

  type Props = {
    email?: string;
    /** Whether the person can go to the provider of their organization instead. */
    hasSso?: boolean;
  };

  const { email, hasSso = true }: Props = $props();

  const id = $props.id();

  let step = $state<"password" | "code" | "sso">("password");

  /** What stands in the email field when the person goes on another way. */
  let typed = $state(email);

  /** The address in the field when the person asked for a new password. */
  let forgotten = $state<string>();

  const signIn = createMutation(() => signInMutation);
  const start = createMutation(() => startSsoMutation);
  const passkey = createMutation(() => passkeySignInMutation);
  const offered = createMutation(() => passkeySignInMutation);

  const go = (next: typeof step) => {
    signIn.reset();
    start.reset();
    step = next;
  };

  /** The browser shows the passkeys in the email field until the person takes one. */
  const offer = () => {
    offered.mutate(
      { autoFill: true },
      {
        onError: (error) => {
          // The server did not take the passkey, so the field has to offer them again. Each time needs a person.
          if (error instanceof Failure && (error.status === 400 || error.status === 401)) offer();
        },
      },
    );
  };

  onMount(async () => {
    if (hasPasskeys && (await PublicKeyCredential.isConditionalMediationAvailable())) offer();
  });

  const readEmail = ({ form }: HTMLButtonElement) => (form ? getText(new FormData(form), "email") : "");

  const focusEmail = (node: HTMLElement) => node.querySelector("input")?.focus();
</script>

{#if step === "password"}
  <div class="step" in:arrive>
    <Form
      {id}
      action="Sign in"
      sending="Signing in"
      mutation={signIn}
      send={(values) =>
        signIn.mutate(
          { email: getText(values, "email"), password: getText(values, "current") },
          {
            onSuccess: ({ needsCode }) => {
              if (needsCode) go("code");
            },
          },
        )}
    >
      <EmailField value={email} isFixed={email !== undefined} autocomplete="username webauthn" />
      <CurrentPasswordField label="Password" />
    </Form>
    {#if hasPasskeys}
      <button
        class="button way"
        type="button"
        aria-disabled={passkey.status === "pending"}
        onclick={() => {
          if (passkey.status === "pending") return;
          // Only one request can wait in the browser, so this one ends the offer in the field.
          passkey.mutate({ autoFill: false }, { onSettled: (answer) => answer ?? offer() });
        }}
      >
        <Icon name="key" />Sign in with a passkey
      </button>
    {/if}
    {#if hasSso}
      <button
        class="button way"
        type="button"
        form={id}
        onclick={({ currentTarget }) => {
          typed = readEmail(currentTarget);
          go("sso");
        }}
      >
        <Icon name="organization" />Sign in with single sign-on
      </button>
    {/if}
    {#if passkey.error ?? offered.error}<Problem error={passkey.error ?? offered.error} />{/if}
    <button
      class="text-button small"
      type="button"
      form={id}
      onclick={({ currentTarget }) => (forgotten = readEmail(currentTarget))}
    >
      Forgot your password?
    </button>
  </div>
{:else if step === "code"}
  <CodeForm onback={() => go("password")} />
{:else}
  <div class="step" in:arrive {@attach focusEmail}>
    <Form
      action="Continue"
      sending="Opening your provider"
      mutation={start}
      send={(values) => start.mutate({ email: getText(values, "email") })}
    >
      <EmailField value={typed} isFixed={email !== undefined} />
    </Form>
    <button class="text-button small" type="button" onclick={() => go("password")}>Back to sign in</button>
  </div>
{/if}

{#if forgotten !== undefined}<ForgotPassword email={forgotten} onclose={() => (forgotten = undefined)} />{/if}

<style>
  .step {
    display: grid;
    gap: 0.75rem;
  }

  .way {
    --height: calc(var(--control) + 0.25rem);

    /* The button is as wide as the form, and its icon and text stand in the middle. */
    --icon-side: var(--text-side);
  }
</style>
