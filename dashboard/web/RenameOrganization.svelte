<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { NAME } from "../shared/limits.ts";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { renameOrganizationMutation } from "./organizations.ts";
  import type { Organization } from "./people.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { organization: Organization; onclose: () => void };

  const { organization, onclose }: Props = $props();

  const rename = createMutation(() => renameOrganizationMutation(organization));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Change the name">
      <Form
        action="Save name"
        sending="Saving name"
        mutation={rename}
        send={(values) => rename.mutate(getText(values, "name"), { onSuccess: close })}
      >
        <Field
          label="Name"
          name="name"
          value={organization.name}
          autocomplete="off"
          maxlength={NAME.maxLength}
          problem="Enter a name for the organization."
        />
      </Form>
    </Step>
  {/snippet}
</Tray>
