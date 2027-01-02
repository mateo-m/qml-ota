<script lang="ts">
  import { DropdownMenu } from "bits-ui";

  import Icon from "./Icon.svelte";
  import { chooseTheme, theme } from "./theme.svelte.ts";

  const CHOICES = [
    { value: "system", name: "System", icon: "screen" },
    { value: "light", name: "Light", icon: "light" },
    { value: "dark", name: "Dark", icon: "dark" },
  ] as const;
</script>

<DropdownMenu.RadioGroup value={theme.choice} aria-label="Colors">
  {#snippet child({ props })}
    <div {...props} class="themes">
      {#each CHOICES as { value, name, icon } (value)}
        <DropdownMenu.RadioItem {value} closeOnSelect={false} onSelect={() => chooseTheme(value)}>
          {#snippet child({ props })}
            <div {...props} class="theme small"><Icon name={icon} />{name}</div>
          {/snippet}
        </DropdownMenu.RadioItem>
      {/each}
    </div>
  {/snippet}
</DropdownMenu.RadioGroup>

<style>
  .themes {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.25rem;
    margin-block-end: 0.5rem;
    padding: 0.25rem;
    border-radius: var(--radius);
    background: var(--fill);
  }

  .theme {
    display: grid;
    justify-items: center;
    gap: 0.125rem;
    padding-block: 0.375rem;
    border-radius: var(--radius-small);
    font-weight: 500;
    color: var(--text-quiet);
    cursor: pointer;

    &[data-highlighted] {
      color: var(--text);
      outline: 2px solid var(--primary);
    }

    &[data-state="checked"] {
      color: var(--text);
      background: var(--thumb);
      box-shadow: var(--shadow-thumb);
    }

    &:active {
      background: var(--fill-strong);
    }
  }
</style>
