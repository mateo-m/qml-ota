<script lang="ts">
  import { explainSharedDomain } from "../../src/channel.js";
  import { type Channel, countDay, listDays } from "./channel.ts";
  import DayChart from "./DayChart.svelte";
  import Details from "./Details.svelte";
  import { formatDay, formatNumber } from "./format.ts";

  type Props = { channel: Channel };

  const { channel }: Props = $props();

  const advice = explainSharedDomain(location.origin);

  const rows = $derived(
    channel.counts
      .reduce<{ day: string; version: string; opened: number; failed: number }[]>(
        (list, { day, version, outcome, devices }) => {
          const known = list.find((row) => row.day === day && row.version === version);

          if (known) known[outcome] = devices;
          else list.push({ day, version, opened: 0, failed: 0, [outcome]: devices });

          return list;
        },
        [],
      )
      .reverse(),
  );
</script>

<Details
  title="Devices"
  note={channel.counts.length > 0
    ? `${formatNumber(countDay(channel, channel.days.at(-1), "opened"))} today`
    : "No reports yet"}
>
  {#if channel.counts.length > 0}
    <DayChart days={listDays([channel])} hasLive={channel.live !== null} />
    <!-- svelte-ignore a11y_no_noninteractive_tabindex: Safari does not scroll it with the keys otherwise -->
    <div class="scroll" role="region" aria-label="Devices per day and version" tabindex="0">
      <table class="small">
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Version</th>
            <th scope="col" class="number">Opened</th>
            <th scope="col" class="number">Failed</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as { day, version, opened, failed } (`${day} ${version}`)}
            <tr>
              <td>{formatDay(day)}</td>
              <td>{version}</td>
              <td class="number">{formatNumber(opened)}</td>
              <td class="number">{formatNumber(failed)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <p class="quiet small">
      A device counts once a day for each version that it opens. Days are in UTC. The numbers are an estimate, because
      anyone with the report address can send a report.
    </p>
  {:else}
    <p class="quiet">
      No device sent a report in the last {channel.days.length} days. To count your devices, add
      <code translate="no">property string otaReports</code> to the <code>settings</code> of your launcher, and set
      <code>reports</code> in its <code>UpdateLoader</code> to this address:
    </p>
    <p class="address"><code translate="no">{location.origin}/reports/{channel.name}/</code></p>
    {#if advice}
      <p class="quiet">{advice}</p>
    {/if}
  {/if}
</Details>

<style>
  .scroll {
    max-block-size: 16rem;
    border-block-start: 1px solid var(--line);
    overflow: hidden auto;
    overscroll-behavior: contain;
  }

  thead th {
    position: sticky;
    inset-block-start: 0;
    background: var(--surface);
  }

  .address {
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius);
    background: var(--fill);
  }
</style>
