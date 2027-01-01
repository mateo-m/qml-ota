<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { ROLE_NAME } from "../shared/limits.ts";
  import type { Role } from "../shared/permissions.ts";
  import { ABILITY_NAMES } from "./abilities.ts";
  import CheckField from "./CheckField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { deleteRoleMutation, type ListedRole, type Organization, saveRoleMutation } from "./people.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    organization: Organization;
    /** The role of the person who edits. It limits what the other role can do. */
    viewer: Role;
    /** `null` for a new role. */
    role: ListedRole | null;
    onclose: () => void;
  };

  const { organization, viewer, role, onclose }: Props = $props();

  let isDeleting = $state(false);

  const save = createMutation(() => saveRoleMutation(organization, role?.id ?? null));
  const remove = createMutation(() => deleteRoleMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isDeleting && role}
      <Step
        title="Delete the role {role.name}?"
        onback={() => (isDeleting = false)}
        other={{ label: "Keep role", onclick: close }}
      >
        <p>You cannot give this role to people any more.</p>
        <Form
          action="Delete role"
          sending="Deleting role"
          tone="danger"
          mutation={remove}
          send={() => role.id !== null && remove.mutate(role.id, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step
        title={role?.name ?? "Create a role"}
        other={role ? { label: "Delete role", onclick: () => (isDeleting = true) } : undefined}
      >
        <Form
          action={role ? "Save role" : "Create role"}
          sending={role ? "Saving role" : "Creating role"}
          mutation={save}
          send={(values) =>
            save.mutate(
              {
                name: getText(values, "name").trim(),
                abilities: viewer.abilities.filter((ability) => values.getAll("abilities").includes(ability)),
              },
              { onSuccess: close },
            )}
        >
          <Field
            label="Name"
            name="name"
            value={role?.name}
            autocomplete="off"
            maxlength={ROLE_NAME.maxLength}
            problem="Enter a name for the role."
          />
          <fieldset>
            <legend>This role can</legend>
            {#each viewer.abilities as ability (ability)}
              <CheckField
                label={ABILITY_NAMES[ability]}
                name="abilities"
                value={ability}
                isChecked={role?.abilities.includes(ability) ?? false}
              />
            {/each}
          </fieldset>
          <p class="quiet small">Every role sees the channels and the people.</p>
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  fieldset {
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    margin-block-end: 0.25rem;
    padding: 0;
    font-weight: 500;
  }
</style>
