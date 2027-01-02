<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type App, disconnectAppMutation } from "./apps.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { app: App; onclose: () => void };

  const { app, onclose }: Props = $props();

  const disconnect = createMutation(() => disconnectAppMutation(app.id));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Disconnect {app.name}?" other={{ label: "Keep app", onclick: close }}>
      <p>
        It cannot use the dashboard any more until you connect it again. What it changed in your channels stays as it
        is.
      </p>
      <Form
        action="Disconnect app"
        sending="Disconnecting app"
        tone="danger"
        mutation={disconnect}
        send={() => disconnect.mutate(undefined, { onSuccess: close })}
      />
    </Step>
  {/snippet}
</Tray>
