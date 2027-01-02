<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import NewSecret from "./NewSecret.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";
  import WebhookForm from "./WebhookForm.svelte";
  import { addWebhookMutation } from "./webhooks.ts";

  type Props = { organization: string; onclose: () => void };

  const { organization, onclose }: Props = $props();

  const add = createMutation(() => addWebhookMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if add.status === "success"}
      <NewSecret secret={add.data.secret} onclose={close} />
    {:else}
      <Step title="Add a webhook">
        <WebhookForm
          action="Add webhook"
          sending="Adding webhook"
          mutation={add}
          send={(values) => add.mutate(values)}
        />
      </Step>
    {/if}
  {/snippet}
</Tray>
