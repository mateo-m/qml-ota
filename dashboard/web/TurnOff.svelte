<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { turnOffMutation } from "./channel.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { name: string; onclose: () => void };

  const { name, onclose }: Props = $props();

  const turnOff = createMutation(() => turnOffMutation(name));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Turn off updates?" other={{ label: "Keep updates on", onclick: close }}>
      <p>
        At their next start, devices open the version that is installed on them. Your uploaded versions stay here, and
        you can make one live again at any time.
      </p>
      <Form
        action="Turn off updates"
        sending="Turning off updates"
        tone="danger"
        mutation={turnOff}
        send={() => turnOff.mutate(undefined, { onSuccess: close })}
      />
    </Step>
  {/snippet}
</Tray>
