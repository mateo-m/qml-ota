<script lang="ts">
  import { RadioGroup } from "bits-ui";

  import { canGive } from "../shared/permissions.ts";
  import { describeRole } from "./abilities.ts";
  import { getRoleName } from "./format.ts";
  import Icon from "./Icon.svelte";
  import type { People } from "./people.ts";

  type Props = { people: People; value: string };

  const { people, value }: Props = $props();
  const id = $props.id();

  const choices = $derived(
    people.roles.filter((role) => canGive(people.role, role) && (role.name === "owner" || people.members.length > 0)),
  );
</script>

<div class="field">
  <span {id} class="label">Role</span>
  <RadioGroup.Root name="role" {value} aria-labelledby={id}>
    {#snippet child({ props })}
      <div {...props} class="roles">
        {#each choices as role, index (role.name)}
          <RadioGroup.Item value={role.name} aria-labelledby="{id}-{index}" aria-describedby="{id}-{index}-can">
            {#snippet child({ props })}
              <button {...props} class="role">
                <span id="{id}-{index}" class="name">{getRoleName(role.name)}</span>
                <span id="{id}-{index}-can" class="quiet small">{describeRole(role)}</span>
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

  .roles {
    display: grid;
    gap: 0.375rem;
  }

  .role {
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
