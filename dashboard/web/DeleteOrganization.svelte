<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Form from "./Form.svelte";
  import { deleteOrganizationMutation } from "./organizations.ts";
  import type { Organization } from "./people.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: Organization; onclose: () => void };

  const { organization, onclose }: Props = $props();

  const remove = createMutation(() => deleteOrganizationMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Delete {organization.name}?" other={{ label: "Keep organization", onclick: close }}>
      <p>
        Its roles, its invitations and its log go away. People who are in no other organization lose their account too.
        You cannot undo this.
      </p>
      <Form
        action="Delete organization"
        sending="Deleting organization"
        tone="danger"
        mutation={remove}
        send={() => remove.mutate()}
      />
    </Step>
  {/snippet}
</Tray>
