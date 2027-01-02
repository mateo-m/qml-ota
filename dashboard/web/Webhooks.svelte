<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { EVENTS, WEBHOOK_EVENTS, type WebhookEvent } from "../shared/events.ts";
  import { MOST_WEBHOOKS } from "../shared/limits.ts";
  import AddWebhook from "./AddWebhook.svelte";
  import { formatList } from "./format.ts";
  import HiddenHeader from "./HiddenHeader.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";
  import Retry from "./Retry.svelte";
  import WebhookTray from "./Webhook.svelte";
  import { type Webhook, webhooksQuery } from "./webhooks.ts";

  type Props = { organization: string };

  const { organization }: Props = $props();

  let open = $state.raw<Webhook | "new" | null>(null);

  const webhooks = createQuery(() => webhooksQuery(organization));

  const describeEvents = (events: readonly WebhookEvent[]) => {
    if (events.length === WEBHOOK_EVENTS.length) return "All events";

    const [first, ...others] = events.map((event) => EVENTS[event]);

    return first === undefined ? "No events" : formatList([first, ...others.map((name) => name.toLowerCase())]);
  };

  const getStatus = ({ isOn, last }: Webhook) => {
    if (!isOn) return { word: "Off", tone: null };

    return last === "failed" ? { word: "Last one failed", tone: "critical" } : { word: "On", tone: "good" };
  };

  const close = () => {
    open = null;
  };
</script>

<section class="card rows" aria-labelledby="webhooks">
  <h2 id="webhooks">Webhooks</h2>
  <div class="intro">
    <p class="quiet">Tell another server when something happens in your channels, such as your chat or your build.</p>
    {#if webhooks.data && webhooks.data.length < MOST_WEBHOOKS}
      <button class="button" aria-haspopup="dialog" onclick={() => (open = "new")}>Add webhook</button>
    {/if}
  </div>
  {#if webhooks.isLoadingError}
    <div class="panels"><Retry query={webhooks} /></div>
  {:else if webhooks.data && webhooks.data.length > 0}
    <table>
      <HiddenHeader columns={["Webhook", "Status"]} />
      <tbody>
        {#each webhooks.data as webhook (webhook.id)}
          {const { word, tone } = $derived(getStatus(webhook))}
          <tr animate:flip={getReflow()} in:arrive out:leave>
            <td>
              <button class="open" aria-haspopup="dialog" translate="no" onclick={() => (open = webhook)}
                >{webhook.url.replace(/^https?:\/\//, "")}</button
              >
              <div class="quiet small">{describeEvents(webhook.events)}</div>
            </td>
            <td class="status"><span class={["badge", tone]}>{word}</span></td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

{#if open === "new"}
  <AddWebhook {organization} onclose={close} />
{:else if open}
  {const chosen = $derived(open)}
  <WebhookTray {organization} webhook={webhooks.data?.find(({ id }) => id === chosen.id) ?? chosen} onclose={close} />
{/if}

<style>
  .intro {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1rem;

    p {
      flex: 1 1 18rem;
    }
  }

  td:first-child {
    inline-size: 100%;
    /* A long address ends with dots instead of making the table wider. */
    max-inline-size: 0;
  }

  .open {
    max-inline-size: 100%;
    overflow: clip;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status {
    text-align: end;
  }
</style>
