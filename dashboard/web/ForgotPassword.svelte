<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import EmailField from "./EmailField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { askForLinkMutation } from "./session.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { email: string; onclose: () => void };

  const { email, onclose }: Props = $props();

  const askForLink = createMutation(() => askForLinkMutation);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if askForLink.status === "success"}
      <Step title="Ask for your link" main={{ label: "Done", onclick: close }}>
        <p>
          If this email has an account, a link is now in the log of the server. Ask the person who runs the server to
          send it to you. It works for one hour.
        </p>
      </Step>
    {:else}
      <Step title="Get a new password">
        <p>This dashboard sends no email. It writes a link in the log of its server.</p>
        <Form
          action="Create link"
          sending="Creating link"
          mutation={askForLink}
          send={(values) => askForLink.mutate(getText(values, "email"))}
        >
          <EmailField value={email} />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
