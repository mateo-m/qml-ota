<!-- The step that proves the email domain of an organization with a DNS record. -->
<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import CopyField from "./CopyField.svelte";
  import Form from "./Form.svelte";
  import type { Connection } from "./sso.ts";
  import { proveDomainMutation } from "./sso.ts";
  import Step from "./Step.svelte";

  type Props = { organization: string; connection: Connection; onclose: () => void };

  const { organization, connection, onclose }: Props = $props();

  const prove = createMutation(() => proveDomainMutation(organization));
</script>

<Step title="Verify {connection.domain}" other={{ label: "Do it later", onclick: onclose }}>
  <p>Add this TXT record where you manage the domain. Single sign-on starts when the dashboard finds it.</p>
  <CopyField label="Name" text={connection.record.name} action="Copy name" />
  <CopyField label="Value" text={connection.record.value} action="Copy value" />
  <Form
    action="Verify domain"
    sending="Looking for the record"
    mutation={prove}
    send={() => prove.mutate(undefined, { onSuccess: onclose })}
  />
</Step>
