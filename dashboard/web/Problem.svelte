<script lang="ts">
  import { Failure } from "./api.ts";
  import Icon from "./Icon.svelte";

  type Props = { error: unknown };

  const { error }: Props = $props();
  const details = $derived(error instanceof Failure ? error.details : []);
</script>

<div class="problem small" role="alert">
  <Icon name="warning" />
  <div>
    <p>{error instanceof Error ? error.message : String(error)}</p>
    {#if details.length > 0}
      <ul>
        {#each details as detail (detail)}<li><code>{detail}</code></li>{/each}
      </ul>
    {/if}
  </div>
</div>

<style>
  .problem {
    display: flex;
    gap: 0.625rem;
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius);
    color: var(--critical);
    background: var(--critical-fill);
  }

  ul {
    max-block-size: 10rem;
    margin-block-start: 0.25rem;
    overflow: auto;
  }
</style>
