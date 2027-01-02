<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type Channel, stopRolloutMutation } from "./channel.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { channel: Channel; onclose: () => void };

  const { channel, onclose }: Props = $props();

  const stop = createMutation(() => stopRolloutMutation(channel.name));

  // The rollout is gone while the tray closes, and the text must not change then.
  // svelte-ignore state_referenced_locally
  const version = channel.rollout?.version;
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Stop the rollout of {version}?" other={{ label: "Keep rollout", onclick: close }}>
      <p>
        At their next start, devices with {version} go back to {channel.live?.version ?? "their installed version"}. You
        can roll it out again at any time.
      </p>
      <Form
        action="Stop rollout"
        sending="Stopping rollout"
        tone="danger"
        mutation={stop}
        send={() => stop.mutate(undefined, { onSuccess: close })}
      />
    </Step>
  {/snippet}
</Tray>
