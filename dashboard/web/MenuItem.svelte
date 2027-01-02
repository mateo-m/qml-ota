<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import type { Snippet } from "svelte";

  type Props = { children: Snippet } & (
    { href: string; isCurrent: boolean; onselect?: never } | { onselect: () => void; href?: never; isCurrent?: never }
  );

  const { href, isCurrent, onselect, children }: Props = $props();
</script>

<!-- The menu stays for an action, because its error shows there. -->
<DropdownMenu.Item closeOnSelect={onselect === undefined} onSelect={() => onselect?.()}>
  {#snippet child({ props })}
    {#if href !== undefined}
      <a {...props} class="item" {href} aria-current={isCurrent ? "true" : undefined}>{@render children()}</a>
    {:else}
      <div {...props} class="item">{@render children()}</div>
    {/if}
  {/snippet}
</DropdownMenu.Item>

<style>
  .item {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-block-size: var(--control);
    padding: 0.25rem 0.5rem;
    border-radius: var(--radius);
    font-weight: 500;
    text-decoration: none;
    overflow-wrap: anywhere;
    cursor: pointer;

    &[data-highlighted] {
      background: var(--fill);
      outline: none;
    }

    &:active {
      background: var(--fill-strong);
    }
  }
</style>
