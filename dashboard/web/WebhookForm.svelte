<script lang="ts">
  import { EVENTS, isWebhookEvent, WEBHOOK_EVENTS, type WebhookEvent } from "../shared/events.ts";
  import { ADDRESS_LENGTH } from "../shared/limits.ts";
  import CheckField from "./CheckField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";

  type Props = {
    action: string;
    sending: string;
    /** Empty for a new webhook. */
    url?: string;
    events?: readonly WebhookEvent[];
    mutation: { readonly status: "idle" | "pending" | "success" | "error"; readonly error: Error | null };
    send: (values: { url: string; events: WebhookEvent[] }) => void;
  };

  const { action, sending, url, events = WEBHOOK_EVENTS, mutation, send }: Props = $props();
</script>

<Form
  {action}
  {sending}
  {mutation}
  send={(values) =>
    send({
      url: getText(values, "url").trim(),
      events: values.getAll("events").filter((name) => typeof name === "string" && isWebhookEvent(name)),
    })}
>
  <Field
    label="Address"
    name="url"
    type="url"
    value={url}
    autocomplete="off"
    maxlength={ADDRESS_LENGTH}
    hint="The dashboard sends the messages to this HTTPS address."
    problem="Enter an address, such as https://example.com/hook."
  />
  <fieldset>
    <legend>Send a message for</legend>
    {#each WEBHOOK_EVENTS as event (event)}
      <CheckField label={EVENTS[event]} name="events" value={event} isChecked={events.includes(event)} />
    {/each}
  </fieldset>
</Form>

<style>
  fieldset {
    min-inline-size: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  legend {
    margin-block-end: 0.25rem;
    padding: 0;
    font-weight: 500;
  }
</style>
