<script lang="ts">
  import Icon from "./Icon.svelte";

  type Props = { label: string; name: string; value: string; isChecked: boolean };

  const { label, name, value, isChecked }: Props = $props();
</script>

<label>
  <input type="checkbox" {name} {value} defaultChecked={isChecked} />
  <span class="box"><Icon name="check" /></span>
  {label}
</label>

<style>
  label {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-block-size: calc(var(--control) + 0.25rem);
    cursor: pointer;
    user-select: none;
  }

  input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .box {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 1.25rem;
    block-size: 1.25rem;
    border: 1px solid var(--edge-field);
    border-radius: var(--radius-small);
    color: var(--on-primary);
    background-color: var(--surface);
    transition:
      background-color 140ms ease,
      border-color 140ms ease;

    :checked + & {
      border-color: transparent;
      background-color: var(--primary);
    }

    :focus-visible + & {
      outline: 2px solid var(--primary);
      outline-offset: 2px;
    }

    label:active & {
      border-color: var(--primary);
    }

    :global(svg) {
      opacity: 0;
      transition: opacity 140ms ease;
    }

    :checked + & :global(svg) {
      opacity: 1;
    }

    @media (forced-colors: active) {
      :checked + & {
        background-color: Highlight;
      }
    }

    @media (prefers-reduced-motion: no-preference) {
      :global(svg) {
        scale: 0.7;
        transition:
          opacity 140ms ease,
          scale 300ms var(--spring);
      }

      :checked + & :global(svg) {
        scale: 1;
      }
    }
  }
</style>
