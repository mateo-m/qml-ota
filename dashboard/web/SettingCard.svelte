<script lang="ts">
  import type { Snippet } from "svelte";

  type Props = {
    title: string;
    /** Groups of a `dt` and its `dd`s. The last one can have the class `actions`. */
    children: Snippet;
  };

  const { title, children }: Props = $props();
  const id = $props.id();
</script>

<section class="card" aria-labelledby={id}>
  <h2 {id}>{title}</h2>
  <dl>{@render children()}</dl>
</section>

<style>
  section {
    container-type: inline-size;
  }

  dl > :global(div) {
    display: grid;
    grid-template-columns: 11rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.375rem 1rem;
    min-block-size: 3rem;
    padding-block: 0.5rem;
  }

  dl > :global(div + div) {
    border-block-start: 1px solid var(--line);
  }

  dl > :global(div > dt) {
    font-weight: 500;
  }

  dl > :global(div > dd) {
    overflow-wrap: anywhere;
  }

  @container (inline-size < 42rem) {
    dl > :global(div) {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
