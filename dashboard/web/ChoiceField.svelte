<script lang="ts">
  import { RadioGroup } from "bits-ui";

  import Icon from "./Icon.svelte";

  type Props = {
    label: string;
    name: string;
    value: string;
    choices: readonly { readonly value: string; readonly name: string; readonly hint: string }[];
    onchoose?: (value: string) => void;
  };

  const { label, name, value, choices, onchoose }: Props = $props();
  const id = $props.id();
</script>

<div class="field">
  <span {id} class="label">{label}</span>
  <RadioGroup.Root {name} {value} onValueChange={(choice) => onchoose?.(choice)} aria-labelledby={id}>
    {#snippet child({ props })}
      <div {...props} class="choices">
        {#each choices as choice, index (choice.value)}
          <RadioGroup.Item value={choice.value} aria-labelledby="{id}-{index}" aria-describedby="{id}-{index}-hint">
            {#snippet child({ props })}
              <button {...props} class="choice">
                <span id="{id}-{index}" class="name">{choice.name}</span>
                <span id="{id}-{index}-hint" class="quiet small">{choice.hint}</span>
                <span class="mark"><Icon name="check" /></span>
              </button>
            {/snippet}
          </RadioGroup.Item>
        {/each}
      </div>
    {/snippet}
  </RadioGroup.Root>
</div>

<style>
  .field {
    display: grid;
    gap: 0.375rem;
  }

  .label {
    font-weight: 500;
  }

  .choices {
    display: grid;
    gap: 0.375rem;
  }

  .choice {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 0.75rem;
    padding: 0.625rem 0.75rem;
    border: 1px solid var(--edge-button);
    border-radius: var(--radius);
    text-align: start;
    background: var(--surface);
    cursor: pointer;
    transition:
      border-color 140ms ease,
      background-color 140ms ease;

    &:active {
      background: var(--fill-strong);
    }

    &[data-state="checked"] {
      border-color: var(--primary);
      background: color-mix(in oklch, transparent, var(--primary) 6%);
    }
  }

  .name {
    font-weight: 500;
  }

  .mark {
    grid-area: 1 / 2 / span 2;
    align-self: center;
    color: var(--primary);
    opacity: 0;
    transition: opacity 140ms ease;

    [data-state="checked"] > & {
      opacity: 1;
    }

    @media (prefers-reduced-motion: no-preference) {
      scale: 0.8;
      transition:
        opacity 140ms ease,
        scale 300ms var(--spring);

      [data-state="checked"] > & {
        scale: 1;
      }
    }
  }
</style>
