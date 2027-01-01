<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import CurrentPasswordField from "./CurrentPasswordField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import PasswordField from "./PasswordField.svelte";
  import { changePasswordMutation } from "./session.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { onclose: () => void };

  const { onclose }: Props = $props();

  const changePassword = createMutation(() => changePasswordMutation);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if changePassword.status === "success"}
      <Step title="Password changed" main={{ label: "Done", onclick: close }}>
        <p>You stay signed in here. All other browsers are signed out.</p>
      </Step>
    {:else}
      <Step title="Change password">
        <Form
          action="Change password"
          sending="Changing password"
          mutation={changePassword}
          send={(values) =>
            changePassword.mutate({
              currentPassword: getText(values, "current"),
              newPassword: getText(values, "next"),
            })}
        >
          <CurrentPasswordField label="Current password" />
          <PasswordField label="New password" name="next" />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
