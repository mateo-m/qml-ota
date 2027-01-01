<script lang="ts">
  import type { Snippet } from "svelte";

  type Props = { name: string; children: Snippet };

  const { name, children }: Props = $props();
</script>

<div>
  <dt class="quiet">{name}</dt>
  <dd>{@render children()}</dd>
</div>

<style>
  div {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0.25rem 1rem;
    padding-block: 0.5rem;

    &:not(:first-child) {
      border-block-start: 1px solid var(--line);
    }
  }

  dd {
    text-align: end;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
</style>
