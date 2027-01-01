<script lang="ts">
  import { fade } from "svelte/transition";

  import Morph from "./Morph.svelte";
  import Spinner from "./Spinner.svelte";

  type Props = {
    text: string;
    /** The text while the server works. */
    sending: string;
    isSending: boolean;
  };

  const { text, sending, isSending }: Props = $props();

  // The server often answers sooner than a person can read, and then the button keeps its text.
  const WAIT_MS = 150;
</script>

<span class="label">
  <span class={["text", { hidden: isSending }]} aria-hidden={isSending}><Morph {text} /></span>
  {#if isSending}
    <span class="sending" in:fade={{ delay: WAIT_MS, duration: 160 }} out:fade={{ duration: 120 }}>
      <Spinner />{sending}
    </span>
  {/if}
</span>

<style>
  .label {
    display: inline-grid;
    place-items: center;

    > * {
      grid-area: 1 / 1;
    }
  }

  .text {
    transition: opacity 160ms ease;

    &.hidden {
      opacity: 0;
      transition-delay: 150ms;
    }
  }

  .sending {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
</style>
