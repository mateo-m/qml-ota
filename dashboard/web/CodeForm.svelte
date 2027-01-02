<!-- The second step of the sign-in: a code from the authenticator app, or a backup code. -->
<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import CodeField from "./CodeField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { arrive } from "./motion.ts";
  import { sendCodeMutation } from "./session.ts";

  type Props = { onsuccess?: () => void; onback: () => void };

  const { onsuccess, onback }: Props = $props();

  let kind = $state<"app" | "backup">("app");

  const sendCode = createMutation(() => sendCodeMutation);

  const change = () => {
    sendCode.reset();
    kind = kind === "app" ? "backup" : "app";
  };

  const focusCode = (node: HTMLElement) => node.querySelector("input")?.focus();
</script>

{#key kind}
  <div class="step" in:arrive {@attach focusCode}>
    <Form
      action="Continue"
      sending="Checking the code"
      mutation={sendCode}
      send={(values) => {
        const code = getText(values, "code");

        sendCode.mutate(
          { kind, code: kind === "app" ? code.replaceAll(/\D/g, "") : code.trim() },
          { onSuccess: () => onsuccess?.() },
        );
      }}
    >
      {#if kind === "app"}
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
      <button class="text-button small" type="button" onclick={change}>
        {kind === "app" ? "Use a backup code" : "Use your authenticator app"}
      </button>
      <button class="text-button small" type="button" onclick={onback}>Back to sign in</button>
    </div>
  </div>
{/key}

<style>
  .step {
    display: grid;
    gap: 0.75rem;
  }

  .ways {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 0 1rem;
  }
</style>
