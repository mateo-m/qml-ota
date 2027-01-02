<script lang="ts">
  import type { Channel } from "./channel.ts";
  import { ping } from "./motion.ts";

  type Props = {
    /** `undefined` while the page does not know it. */
    channel: Channel | undefined;
    hasFailed?: boolean;
  };

  const { channel, hasFailed = false }: Props = $props();

  const status = $derived.by(() => {
    if (hasFailed || channel?.served.status === "error") return { word: "Unreachable", tone: "critical" };
    if (channel?.live) return { word: "Live", tone: "good" };
    if (channel?.rollout) return { word: "Rollout", tone: "good" };

    return channel && { word: channel.versions.length > 0 ? "Off" : "Empty", tone: null };
  });
</script>

{#if status}
  <span class={["badge", status.tone]}>
    <!-- A version that goes live sends one ring out. Nothing moves when the page opens. -->
    {#key channel?.live?.revision}<span class="ring" in:ping></span>{/key}{status.word}
  </span>
{/if}

<style>
  .badge {
    position: relative;
  }

  .ring {
    position: absolute;
    inset-block-start: calc(50% - var(--icon) / 2);
    inset-inline-start: var(--icon-side);
    inline-size: var(--icon);
    block-size: var(--icon);
    border-radius: 50%;
    background: currentColor;
    opacity: 0;
    pointer-events: none;
  }

  .badge:not(.good) .ring {
    display: none;
  }
</style>
