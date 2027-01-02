<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";
  import { onMount } from "svelte";

  import { Failure } from "./api.ts";
  import { hasPasskeys } from "./auth.ts";
  import CodeField from "./CodeField.svelte";
  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import EmailField from "./EmailField.svelte";
  import Field from "./Field.svelte";
  import ForgotPassword from "./ForgotPassword.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Icon from "./Icon.svelte";
  import { arrive } from "./motion.ts";
  import Problem from "./Problem.svelte";
  import { passkeySignInMutation, sendCodeMutation, signInMutation } from "./session.ts";

  type Props = { email?: string };

  const { email }: Props = $props();

  const id = $props.id();

  let step = $state<"password" | "app" | "backup">("password");

  /** The address in the field when the person asked for a new password. */
  let forgotten = $state<string>();

  const signIn = createMutation(() => signInMutation);
  const sendCode = createMutation(() => sendCodeMutation);
  const passkey = createMutation(() => passkeySignInMutation);
  const offered = createMutation(() => passkeySignInMutation);

  const go = (next: typeof step) => {
    signIn.reset();
    sendCode.reset();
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

  const focusCode = (node: HTMLElement) => node.querySelector("input")?.focus();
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
              if (needsCode) go("app");
            },
          },
        )}
    >
      <EmailField value={email} isFixed={email !== undefined} autocomplete="username webauthn" />
      <CurrentPasswordField label="Password" />
    </Form>
    {#if hasPasskeys}
      <button
        class="button passkey"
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
    {#if passkey.error ?? offered.error}<Problem error={passkey.error ?? offered.error} />{/if}
    <button
      class="text-button small"
      type="button"
      form={id}
      onclick={({ currentTarget: { form } }) => (forgotten = form ? getText(new FormData(form), "email") : "")}
    >
      Forgot your password?
    </button>
  </div>
{:else}
  {#key step}
    <div class="step" in:arrive {@attach focusCode}>
      <Form
        action="Continue"
        sending="Checking the code"
        mutation={sendCode}
        send={(values) =>
          step === "password" ||
          sendCode.mutate({
            kind: step,
            code: step === "app" ? getText(values, "code").replaceAll(/\D/g, "") : getText(values, "code").trim(),
          })}
      >
        {#if step === "app"}
          <CodeField />
        {:else}
          <Field
            label="Backup code"
            name="code"
            autocomplete="off"
            autocapitalize="none"
            spellcheck={false}
            hint="One of the codes that you saved. Each one works once."
            problem="Enter one of your backup codes."
          />
        {/if}
      </Form>
      <div class="ways">
        <button class="text-button small" type="button" onclick={() => go(step === "app" ? "backup" : "app")}>
          {step === "app" ? "Use a backup code" : "Use your authenticator app"}
        </button>
        <button class="text-button small" type="button" onclick={() => go("password")}>Back to sign in</button>
      </div>
    </div>
  {/key}
{/if}

{#if forgotten !== undefined}<ForgotPassword email={forgotten} onclose={() => (forgotten = undefined)} />{/if}

<style>
  .step {
    display: grid;
    gap: 0.75rem;
  }

  .passkey {
    --height: calc(var(--control) + 0.25rem);

    /* The button is as wide as the form, and its icon and text stand in the middle. */
    --icon-side: var(--text-side);
  }

  .ways {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 1rem;
  }
</style>
