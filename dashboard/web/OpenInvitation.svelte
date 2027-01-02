<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Form from "./Form.svelte";
  import { formatTime } from "./format.ts";
  import {
    cancelInvitationMutation,
    describeInvitationLink,
    getInvitationLink,
    type Invitation,
    type Organization,
  } from "./people.ts";
  import SendLink from "./SendLink.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: Organization; invitation: Invitation; onclose: () => void };

  const { organization, invitation, onclose }: Props = $props();

  let isCanceling = $state(false);

  const cancelInvitation = createMutation(() => cancelInvitationMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isCanceling}
      <Step
        title="Cancel this invitation?"
        onback={() => (isCanceling = false)}
        other={{ label: "Keep invitation", onclick: close }}
      >
        <p>The link for {invitation.email} stops working.</p>
        <Form
          action="Cancel invitation"
          sending="Canceling invitation"
          tone="danger"
          mutation={cancelInvitation}
          send={() => cancelInvitation.mutate(invitation.id, { onSuccess: close })}
        />
      </Step>
    {:else}
      <SendLink
        title={invitation.email}
        name="Join {organization.name}"
        link={getInvitationLink(invitation.id)}
        note={describeInvitationLink(invitation.email)}
        other={{ label: "Cancel invitation", onclick: () => (isCanceling = true) }}
      >
        <p class="quiet small">The link works until {formatTime(invitation.expires)}.</p>
      </SendLink>
    {/if}
  {/snippet}
</Tray>
