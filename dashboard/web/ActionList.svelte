<!-- What a person can do with the thing that a tray is about. Each line opens another step. -->
<script lang="ts">
  import Icon from "./Icon.svelte";

  type Props = {
    actions: readonly { readonly label: string; readonly isDanger?: boolean; readonly onclick: () => void }[];
  };

  const { actions }: Props = $props();
</script>

<ul>
  {#each actions as { label, isDanger, onclick } (label)}
    <li><button class={{ danger: isDanger }} type="button" {onclick}>{label}<Icon name="next" /></button></li>
  {/each}
</ul>

<style>
  ul {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: clip;
  }

  li + li {
    border-block-start: 1px solid var(--line);
  }

  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    inline-size: 100%;
    min-block-size: calc(var(--control) + 0.5rem);
    padding: 0.25rem 0.75rem;
    border: 0;
    font-weight: 500;
    text-align: start;
    background: none;
    cursor: pointer;

    &.danger {
      color: var(--critical);
    }

    &:focus-visible {
      outline-offset: -2px;
    }

    &:active {
      background: var(--fill-strong);
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover:not(:active) {
        background: var(--fill);
      }
    }

    > :global(svg) {
      color: var(--text-quiet);
    }
  }
</style>
