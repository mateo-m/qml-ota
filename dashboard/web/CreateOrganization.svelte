<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { NAME } from "../shared/limits.ts";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { createOrganizationMutation } from "./organizations.ts";
  import { getPlace } from "./place.svelte.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { onclose: () => void };

  const { onclose }: Props = $props();

  const create = createMutation(() => createOrganizationMutation);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Create an organization">
      <Form
        action="Create organization"
        sending="Creating organization"
        mutation={create}
        send={(values) =>
          create.mutate(getText(values, "name"), {
            onSuccess: ({ slug }) => {
              close();
              location.assign(getPlace(slug, { page: "people" }));
            },
          })}
      >
        <Field
          label="Name"
          name="name"
          autocomplete="off"
          maxlength={NAME.maxLength}
          problem="Enter a name for the organization."
        />
      </Form>
    </Step>
  {/snippet}
</Tray>
