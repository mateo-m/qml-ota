<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import type { Snippet } from "svelte";

  type Props = {
    /** What the button chooses. Its text has the choice. */
    label: string;
    align: "start" | "end";
    trigger: Snippet;
    children: Snippet;
  };

  const { label, align, trigger, children }: Props = $props();
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}<button {...props} class="trigger"
        ><span class="hidden-label">{label}: </span>{@render trigger()}</button
      >{/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content {align} sideOffset={8} collisionPadding={12}>
      {#snippet child({ props, wrapperProps })}
        <div {...wrapperProps}><div {...props} class="menu">{@render children()}</div></div>
      {/snippet}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>

<style>
  .trigger {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    inline-size: 100%;
    min-block-size: 2.5rem;
    padding: 0 0.5rem;
    border: 0;
    border-radius: var(--radius);
    text-align: start;
    background: none;
    cursor: pointer;

    @media (pointer: coarse) {
      min-block-size: 2.75rem;
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover {
        background: var(--fill);
      }
    }

    &:is(:active, [data-state="open"]) {
      background: var(--fill-strong);
    }
  }

  .menu {
    z-index: var(--layer-menu);
    min-inline-size: 14rem;
    max-inline-size: min(20rem, 100vi - 1.5rem);
    max-block-size: var(--bits-dropdown-menu-content-available-height);
    padding: 0.25rem;
    border: 1px solid transparent;
    border-radius: calc(var(--radius) + 0.25rem);
    background: var(--glass) padding-box;
    backdrop-filter: var(--frost);
    box-shadow: var(--shadow);
    overflow: hidden auto;
    overscroll-behavior: contain;
    transform-origin: var(--bits-dropdown-menu-content-transform-origin);
    transition: opacity 120ms ease;

    &:is([data-starting-style], [data-ending-style]) {
      opacity: 0;
    }

    &:focus-visible {
      outline: 1px solid transparent;
    }

    @media (prefers-reduced-motion: no-preference) {
      transition:
        opacity 160ms var(--ease-out),
        scale 300ms var(--spring);

      &[data-starting-style] {
        scale: 0.97;
      }

      &[data-ending-style] {
        scale: 0.97;
        transition-duration: 120ms;
      }
    }
  }
</style>
