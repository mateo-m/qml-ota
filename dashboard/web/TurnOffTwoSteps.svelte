<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { turnOffTwoStepsMutation } from "./account.ts";
  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { onclose: () => void };

  const { onclose }: Props = $props();

  const turnOff = createMutation(() => turnOffTwoStepsMutation);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title="Turn off two-step sign-in?">
      <p>Your password is then enough to sign in. Your backup codes stop working.</p>
      <Form
        action="Turn off two-step sign-in"
        sending="Turning off"
        tone="danger"
        mutation={turnOff}
        send={(values) => turnOff.mutate(getText(values, "current"), { onSuccess: close })}
      >
        <CurrentPasswordField label="Password" />
      </Form>
    </Step>
  {/snippet}
</Tray>
