<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Avatar from "./Avatar.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { changeRoleMutation, type Member, type Organization, type People, removeMemberMutation } from "./people.ts";
  import RoleField from "./RoleField.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: Organization; people: People; member: Member; onclose: () => void };

  const { organization, people, member, onclose }: Props = $props();

  let isRemoving = $state(false);

  const changeRole = createMutation(() => changeRoleMutation(organization));
  const removeMember = createMutation(() => removeMemberMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isRemoving}
      <Step
        title="Remove {member.name}?"
        onback={() => (isRemoving = false)}
        other={{ label: `Keep ${member.name}`, onclick: close }}
      >
        <p>
          {member.name} loses access to {organization.name} at once. If this is their only organization, their account is
          deleted too.
        </p>
        <Form
          action="Remove {member.name}"
          sending="Removing {member.name}"
          tone="danger"
          mutation={removeMember}
          send={() => removeMember.mutate(member.id, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step
        title={member.name}
        other={{ label: `Remove from ${organization.name}`, onclick: () => (isRemoving = true) }}
      >
        <p class="person quiet"><Avatar name={member.name} picture={member.picture} />{member.email}</p>
        <Form
          action="Save role"
          sending="Saving role"
          mutation={changeRole}
          send={(values) => changeRole.mutate({ id: member.id, role: getText(values, "role") }, { onSuccess: close })}
        >
          <RoleField {people} value={member.role} />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .person {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    overflow-wrap: anywhere;
  }
</style>
