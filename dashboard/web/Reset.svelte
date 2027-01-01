<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Centered from "./Centered.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import PasswordField from "./PasswordField.svelte";
  import { replacePasswordMutation } from "./session.ts";

  type Props = { token: string };

  const { token }: Props = $props();

  const replacePassword = createMutation(() => replacePasswordMutation);
</script>

<Centered title="Choose a new password">
  {#if replacePassword.status === "success"}
    <p role="status">Your password is changed, and all browsers are signed out.</p>
    <a class="button primary" href="/">Sign in</a>
  {:else}
    <Form
      action="Change password"
      sending="Changing password"
      mutation={replacePassword}
      send={(values) => replacePassword.mutate({ token, newPassword: getText(values, "password") })}
    >
      <PasswordField label="New password" name="password" />
    </Form>
    <a class="text-button small" href="/">Back to sign in</a>
  {/if}
</Centered>

<style>
  .text-button {
    justify-self: center;
    margin-block: -0.5rem;
  }
</style>
