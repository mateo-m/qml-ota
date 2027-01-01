<script lang="ts">
  import { encode } from "uqr";

  type Props = { text: string; label: string };

  const { text, label }: Props = $props();

  const QUIET = 2;

  const code = $derived(encode(text, { border: QUIET }));
  const path = $derived(
    code.data.flatMap((row, y) => row.flatMap((isDark, x) => (isDark ? [`M${x} ${y}h1v1h-1z`] : []))).join(""),
  );
</script>

<svg viewBox="0 0 {code.size} {code.size}" role="img" aria-label={label}><path d={path} /></svg>

<style>
  /* A camera needs dark squares on a light field, also in the dark theme. */
  svg {
    display: block;
    inline-size: min(12rem, 100%);
    margin-inline: auto;
    border-radius: var(--radius);
    fill: var(--code);
    background: var(--code-ground);
    shape-rendering: crispedges;
  }
</style>
