<script lang="ts">
  import { createQueries } from "@tanstack/svelte-query";

  import Activity from "./Activity.svelte";
  import AppIcon from "./AppIcon.svelte";
  import { channelQuery, countDay, listDays } from "./channel.ts";
  import DayChart from "./DayChart.svelte";
  import { formatNumber } from "./format.ts";
  import Icon from "./Icon.svelte";
  import PageHeader from "./PageHeader.svelte";
  import { getPlace } from "./place.svelte.ts";
  import type { Membership } from "./session.ts";
  import Status from "./Status.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = { organization: Membership };

  const { organization }: Props = $props();

  const queries = createQueries(() => ({ queries: organization.channels.map(({ name }) => channelQuery(name)) }));

  const channels = $derived(organization.channels.map(({ name }, index) => ({ name, query: queries[index] })));
  const known = $derived(channels.flatMap(({ name, query }) => (query?.data ? [{ name, data: query.data }] : [])));
  const reporting = $derived(known.map(({ data }) => data).filter(({ counts }) => counts.length > 0));
  /** A sum of some channels is a wrong number. */
  const isCounted = $derived(known.length === channels.length);
  const activity = $derived(
    known
      .flatMap(({ name, data }) => data.activity.map((entry) => ({ ...entry, channel: name })))
      .sort((first, second) => second.at - first.at),
  );
</script>

<svelte:head><title>{organization.name} · Updates</title></svelte:head>

<PageHeader title="Overview" />

<div class="panels">
  {#if isCounted && reporting.length > 0}
    <section class="card focus live" aria-label="Devices">
      <DayChart days={listDays(reporting)} hasLive={reporting.some(({ live }) => live !== null)} />
    </section>
  {/if}

  <section class="card rows" aria-labelledby="channels">
    <h2 id="channels">Channels</h2>
    <table>
      <HiddenHeader columns={["Channel", "Status", "Devices today"]} />
      <tbody>
        {#each channels as { name, query } (name)}
          {const channel = $derived(query?.data)}
          {const failed = $derived(channel ? countDay(channel, channel.days.at(-1), "failed") : 0)}
          <tr>
            <td>
              <div class="channel">
                <AppIcon {name} size="medium" />
                <div>
                  <a class="open" href={getPlace(organization.slug, { channel: name })} translate="no">{name}</a>
                  {#if channel?.live || channel?.rollout}
                    <div class="quiet small">
                      {[
                        channel.live?.version,
                        channel.rollout && `${channel.rollout.version} for ${channel.rollout.share}%`,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </div>
                  {/if}
                </div>
              </div>
            </td>
            <td><Status {channel} hasFailed={query?.status === "error"} /></td>
            <td class="number">
              {#if channel && channel.counts.length > 0}
                {formatNumber(countDay(channel, channel.days.at(-1), "opened"))} <span class="unit quiet">today</span>
              {/if}
              {#if failed > 0}
                <div class="small"><span class="bad"><Icon name="warning" />{formatNumber(failed)} failed</span></div>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </section>

  <Activity {activity} />
</div>

<style>
  section {
    container-type: inline-size;
  }

  /* The cells are empty until the channels arrive, and WebKit does not measure their columns again. */
  table {
    table-layout: fixed;
  }

  table :global(th:first-child) {
    inline-size: 44%;
  }

  .channel {
    display: flex;
    align-items: center;
    gap: 0.75rem;

    > :last-child {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }
  }

  @container (inline-size < 24rem) {
    .unit {
      display: none;
    }
  }
</style>
