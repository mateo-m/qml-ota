<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { replaceBackupCodesMutation } from "./account.ts";
  import BackupCodes from "./BackupCodes.svelte";
  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { onclose: () => void };

  const { onclose }: Props = $props();

  const replaceCodes = createMutation(() => replaceBackupCodesMutation);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if replaceCodes.status === "success"}
      <Step title="Save your backup codes" main={{ label: "I saved the codes", onclick: close }}>
        <BackupCodes codes={replaceCodes.data} />
      </Step>
    {:else}
      <Step title="Get new backup codes">
        <p>The codes that you have now stop working.</p>
        <Form
          action="Get new codes"
          sending="Creating codes"
          mutation={replaceCodes}
          send={(values) => replaceCodes.mutate(getText(values, "current"))}
        >
          <CurrentPasswordField label="Password" />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
