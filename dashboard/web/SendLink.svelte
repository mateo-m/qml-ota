<script lang="ts">
  import type { Snippet } from "svelte";

  import { createCopy } from "./copy.svelte.ts";
  import CopyButton from "./CopyButton.svelte";
  import Step from "./Step.svelte";
  import type { Action } from "./steps.svelte.ts";

  type Props = {
    title: string;
    link: string;
    /** What the link is for, for the app that it goes to. */
    name: string;
    /** Who the link is for. */
    note: string;
    other: Action;
    children?: Snippet;
  };

  const { title, link, name, note, other, children }: Props = $props();

  const copy = createCopy(() => ({ text: link, label: "Copy link" }));

  // A phone has better ways to send a link than to copy it. A person who changes their mind is not an error.
  const share = () => navigator.share({ title: name, url: link }).catch(() => undefined);
  const canShare = "share" in navigator && matchMedia("(pointer: coarse)").matches;
</script>

<Step {title} {other} main={canShare ? { label: "Share link", onclick: share } : copy}>
  <p>{note}</p>
  <p class="link small"><code translate="no">{link}</code></p>
  {#if canShare}<CopyButton label="Copy link" text={link} />{/if}
  <span class="hidden-label" role="status">{copy.message}</span>
  {@render children?.()}
</Step>

<style>
  .link {
    padding: 0.75rem;
    border-radius: var(--radius);
    background: var(--fill);
    user-select: all;
  }
</style>
