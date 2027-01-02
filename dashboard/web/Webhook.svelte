<script lang="ts">
  import { createMutation, createQuery } from "@tanstack/svelte-query";

  import { EVENTS, type DeliveredEvent } from "../shared/events.ts";
  import ActionList from "./ActionList.svelte";
  import DeliveryStatus from "./DeliveryStatus.svelte";
  import Fact from "./Fact.svelte";
  import Form from "./Form.svelte";
  import { formatAgo, formatTime } from "./format.ts";
  import NewSecret from "./NewSecret.svelte";
  import Retry from "./Retry.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";
  import WebhookForm from "./WebhookForm.svelte";
  import {
    deleteWebhookMutation,
    deliveriesQuery,
    type Delivery,
    editWebhookMutation,
    replaceSecretMutation,
    sendAgainMutation,
    sendTestMutation,
    turnWebhookMutation,
    type Webhook,
  } from "./webhooks.ts";

  type Props = { organization: string; webhook: Webhook; onclose: () => void };

  const { organization, webhook, onclose }: Props = $props();

  type View = "overview" | "edit" | "turn-off" | "secret" | "delete" | Delivery;

  let view = $state.raw<View>("overview");

  const deliveries = createQuery(() => deliveriesQuery(organization, webhook.id));
  const edit = createMutation(() => editWebhookMutation(organization, webhook.id));
  const turn = createMutation(() => turnWebhookMutation(organization, webhook.id));
  const replace = createMutation(() => replaceSecretMutation(organization, webhook.id));
  const remove = createMutation(() => deleteWebhookMutation(organization, webhook.id));
  const test = createMutation(() => sendTestMutation(organization, webhook.id));
  const sendAgain = createMutation(() => sendAgainMutation(organization, webhook.id));

  const go = (next: View) => {
    for (const mutation of [edit, turn, replace, remove, test, sendAgain]) mutation.reset();
    view = next;
  };
  const goBack = () => go("overview");

  const getEventName = (event: DeliveredEvent) => (event === "test" ? "Test" : EVENTS[event]);

  const describeAnswer = ({ answer, problem }: Delivery) =>
    problem ?? (answer === null ? "Not yet" : `HTTP status ${answer}`);
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if view === "edit"}
      <Step title="Change webhook" onback={goBack}>
        <WebhookForm
          action="Save webhook"
          sending="Saving webhook"
          url={webhook.url}
          events={webhook.events}
          mutation={edit}
          send={(values) => edit.mutate(values, { onSuccess: goBack })}
        />
      </Step>
    {:else if view === "turn-off"}
      <Step title="Turn off this webhook?" onback={goBack} other={{ label: "Keep webhook on", onclick: goBack }}>
        <p>It gets no more messages, and the ones that wait are not sent.</p>
        <Form
          action="Turn off"
          sending="Turning off"
          tone="danger"
          mutation={turn}
          send={() => turn.mutate(false, { onSuccess: goBack })}
        />
      </Step>
    {:else if view === "secret" && replace.status === "success"}
      <NewSecret secret={replace.data.secret} onclose={close} />
    {:else if view === "secret"}
      <Step title="Replace the secret?" onback={goBack} other={{ label: "Keep secret", onclick: goBack }}>
        <p>You get a new secret for your server. The old one works for 24 more hours.</p>
        <Form action="Replace secret" sending="Replacing secret" mutation={replace} send={() => replace.mutate()} />
      </Step>
    {:else if view === "delete"}
      <Step title="Delete this webhook?" onback={goBack} other={{ label: "Keep webhook", onclick: goBack }}>
        <p>{new URL(webhook.url).host} gets no more messages. The list of deliveries goes away too.</p>
        <Form
          action="Delete webhook"
          sending="Deleting webhook"
          tone="danger"
          mutation={remove}
          send={() => remove.mutate(undefined, { onSuccess: close })}
        />
      </Step>
    {:else if view !== "overview"}
      {const chosen = $derived(view)}
      {const delivery = $derived(deliveries.data?.find(({ id }) => id === chosen.id) ?? chosen)}
      <Step title={getEventName(delivery.event)} onback={goBack}>
        <dl>
          <Fact name="Status"><DeliveryStatus status={delivery.status} /></Fact>
          <Fact name="Answer">{describeAnswer(delivery)}</Fact>
          <Fact name="Created">{formatTime(delivery.created)}</Fact>
          <Fact name="Attempts">{delivery.attempts}</Fact>
          {#if delivery.next !== null}<Fact name="Next attempt">{formatTime(delivery.next)}</Fact>{/if}
          <Fact name="Message ID"><code translate="no">{delivery.id}</code></Fact>
        </dl>
        {#if webhook.isOn}
          <Form
            action="Send again"
            sending="Sending"
            mutation={sendAgain}
            send={() => sendAgain.mutate(delivery.id, { onSuccess: go })}
          />
        {/if}
      </Step>
    {:else}
      <Step title={new URL(webhook.url).host}>
        <p class="address quiet" translate="no">{webhook.url}</p>
        {#if !webhook.isOn}<p>This webhook is off, and gets no messages.</p>{/if}
        <ActionList
          actions={[
            { label: "Change address and events", onclick: () => go("edit") },
            { label: "Replace secret", onclick: () => go("secret") },
            ...(webhook.isOn ? [{ label: "Turn off", onclick: () => go("turn-off") }] : []),
            { label: "Delete webhook", isDanger: true, onclick: () => go("delete") },
          ]}
        />
        <section aria-labelledby="deliveries">
          <h3 id="deliveries">Recent deliveries</h3>
          {#if deliveries.status === "pending"}
            <p class="quiet small" role="status">Loading</p>
          {:else if deliveries.data === undefined}
            <Retry query={deliveries} />
          {:else if deliveries.data.length === 0}
            <p class="quiet small">Nothing was sent yet. Send a test to try it.</p>
          {:else}
            <ul>
              {#each deliveries.data as delivery (delivery.id)}
                <li>
                  <button type="button" onclick={() => go(delivery)}>
                    <span>
                      <span class="event">{getEventName(delivery.event)}</span>
                      <span class="quiet small">{formatAgo(delivery.created)}</span>
                    </span>
                    <DeliveryStatus status={delivery.status} />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
        {#if webhook.isOn}
          <Form
            action="Send a test"
            sending="Sending a test"
            mutation={test}
            send={() => test.mutate(undefined, { onSuccess: go })}
          />
        {:else}
          <Form
            action="Turn on"
            sending="Turning on"
            mutation={turn}
            send={() => turn.mutate(true, { onSuccess: goBack })}
          />
        {/if}
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .address {
    overflow-wrap: anywhere;
  }

  section {
    display: grid;
    gap: 0.5rem;
  }

  h3 {
    margin: 0;
    font-size: var(--size-body);
    font-weight: 600;
  }

  li + li {
    border-block-start: 1px solid var(--line);
  }

  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    inline-size: 100%;
    min-block-size: calc(var(--control) + 1rem);
    padding: 0.375rem 0;
    border: 0;
    font-weight: 500;
    text-align: start;
    background: none;
    cursor: pointer;

    &:focus-visible {
      outline-offset: -2px;
    }

    &:active {
      color: var(--text-quiet);
    }

    > :first-child {
      display: grid;
      overflow-wrap: anywhere;
    }

    .small {
      font-weight: 400;
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover .event {
        text-decoration: underline;
        text-underline-offset: 0.2em;
      }
    }
  }
</style>
