<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { finishTwoStepsMutation, startTwoStepsMutation } from "./account.ts";
  import BackupCodes from "./BackupCodes.svelte";
  import CodeField from "./CodeField.svelte";
  import CopyButton from "./CopyButton.svelte";
  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import QrCode from "./QrCode.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { onclose: () => void };

  const { onclose }: Props = $props();

  const start = createMutation(() => startTwoStepsMutation);
  const finish = createMutation(() => finishTwoStepsMutation);

  const key = $derived(start.data && new URL(start.data.totpURI).searchParams.get("secret"));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if start.status !== "success"}
      <Step title="Turn on two-step sign-in">
        <p>After your password, the dashboard also asks for a code from an authenticator app on your phone.</p>
        <Form
          action="Continue"
          sending="Checking your password"
          mutation={start}
          send={(values) => start.mutate(getText(values, "current"))}
        >
          <CurrentPasswordField label="Password" />
        </Form>
      </Step>
    {:else if finish.status !== "success"}
      <Step title="Add the dashboard to your app">
        {#if matchMedia("(pointer: coarse)").matches}
          <p>Open your authenticator app, or scan this code with another device.</p>
          <a class="button" href={start.data.totpURI}>Open authenticator app</a>
        {:else}
          <p>Scan this code with your authenticator app.</p>
        {/if}
        <QrCode text={start.data.totpURI} label="Code for your authenticator app" />
        {#if key}
          <div class="key">
            <p class="small"><span class="quiet">Or enter this key:</span> <code translate="no">{key}</code></p>
            <CopyButton label="Copy key" text={key} />
          </div>
        {/if}
        <Form
          action="Turn on"
          sending="Checking the code"
          mutation={finish}
          send={(values) => finish.mutate(getText(values, "code").replaceAll(/\D/g, ""))}
        >
          <CodeField />
        </Form>
      </Step>
    {:else}
      <Step title="Save your backup codes" main={{ label: "I saved the codes", onclick: close }}>
        <BackupCodes codes={start.data.backupCodes} />
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .key {
    display: grid;
    gap: 0.5rem;
    text-align: center;

    code {
      user-select: all;
    }
  }
</style>
