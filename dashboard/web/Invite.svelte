<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import EmailField from "./EmailField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import {
    describeInvitationLink,
    getInvitationLink,
    inviteMutation,
    type Organization,
    type People,
  } from "./people.ts";
  import RoleField from "./RoleField.svelte";
  import SendLink from "./SendLink.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: Organization; people: People; onclose: () => void };

  const { organization, people, onclose }: Props = $props();

  const invite = createMutation(() => inviteMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if invite.status === "success"}
      <SendLink
        title="Send this link"
        name="Join {organization.name}"
        link={getInvitationLink(invite.data.id)}
        note={describeInvitationLink(invite.variables.email)}
        other={{ label: "Done", onclick: close }}
      />
    {:else}
      <Step title="Invite to {organization.name}">
        <Form
          action="Create link"
          sending="Creating link"
          mutation={invite}
          send={(values) => invite.mutate({ email: getText(values, "email"), role: getText(values, "role") })}
        >
          <EmailField autocomplete="off" />
          <RoleField {people} value={people.members.length === 0 ? "owner" : "member"} />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
