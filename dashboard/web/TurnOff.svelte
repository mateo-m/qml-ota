<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type Channel, turnOffMutation } from "./channel.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { channel: Channel; onclose: () => void };

  const { channel, onclose }: Props = $props();

  const turnOff = createMutation(() => turnOffMutation(channel.name));

  // The rollout is gone while the tray closes, and the text must not change then.
  // svelte-ignore state_referenced_locally
  const { rollout } = channel;
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Turn off updates?" other={{ label: "Keep updates on", onclick: close }}>
      <p>
        At their next start, devices open the version that is installed on them. Your uploaded versions stay here, and
        you can make one live again at any time.
      </p>
      {#if channel.devices.length > 0}<p>Your test devices still get what you chose for them.</p>{/if}
      {#if rollout}<p class="warning">This ends the rollout of {rollout.version}.</p>{/if}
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
