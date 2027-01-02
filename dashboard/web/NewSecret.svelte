<script lang="ts">
  import { createCopy } from "./copy.svelte.ts";
  import Step from "./Step.svelte";

  type Props = { secret: string; onclose: () => void };

  const { secret, onclose }: Props = $props();

  const copy = createCopy(() => ({ text: secret, label: "Copy secret" }));
</script>

<Step title="Save the secret" main={copy} other={{ label: "Done", onclick: onclose }}>
  <p>Put this secret in the server that gets the messages. It proves that they come from this dashboard.</p>
  <p class="secret small"><code translate="no">{secret}</code></p>
  <p class="quiet small">You see it only now. If you lose it, replace it with a new one.</p>
  <span class="hidden-label" role="status">{copy.message}</span>
</Step>

<style>
  .secret {
    padding: 0.75rem;
    border-radius: var(--radius);
    background: var(--fill);
    user-select: all;
  }
</style>
