<script lang="ts">
  import type { Snippet } from "svelte";

  import { type Channel, countToday } from "./channel.ts";
  import { formatDevices } from "./format.ts";
  import Morph from "./Morph.svelte";
  import Spinner from "./Spinner.svelte";
  import Status from "./Status.svelte";

  type Props = {
    channel: Channel;
    /** The buttons that change what the devices get. */
    children: Snippet;
  };

  const { channel, children }: Props = $props();

  const host = $derived(new URL(channel.address).host);
  const title = $derived.by(() => {
    if (channel.live) return channel.live.version;
    if (channel.rollout) return "Installed version";

    return channel.versions.length > 0 ? "Updates are off" : "No version yet";
  });
  const opened = $derived(channel.live ? countToday(channel, channel.live.version, "opened") : 0);
</script>

<section class={["card", "focus", { live: channel.live ?? channel.rollout }]} aria-labelledby="live">
  <div class="state">
    <Status {channel} />
    <h2 id="live">
      {#if channel.live}
        <span class="hidden-label">Live version:</span>
      {/if}
      <Morph text={title} />
    </h2>
    <p class="quiet" role="status">
      {#if channel.served.status === "behind"}
        <Spinner />
        <span>
          {channel.served.version && channel.served.version !== channel.live?.version
            ? `${host} still sends ${channel.served.version}.`
            : channel.live && !channel.served.version
              ? `${host} does not send ${channel.live.version} yet.`
              : `${host} still sends the old file.`}
          This can take a few minutes.
        </span>
      {:else if !channel.live && channel.rollout}
        Devices outside the rollout open the version that is installed on them.
      {:else if !channel.live}
        {channel.versions.length > 0
          ? "Devices open their installed version."
          : "Devices open their installed version until you make one live."}
      {:else if opened > 0}
        {formatDevices(opened)} opened it today.
      {:else}
        Devices get it at their next start.
      {/if}
    </p>
  </div>
  <div class="actions">{@render children()}</div>
</section>

<style>
  section {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: space-between;
    gap: 1.25rem;
  }

  .state {
    display: grid;
    grid-template-columns: minmax(0, auto);
    justify-items: start;
    gap: 0.375rem;
  }

  h2 {
    font-size: var(--size-figure);
    font-variant-numeric: tabular-nums;
    line-height: 1.2;
    letter-spacing: -0.02em;

    /* Torph keeps its text on one line, and a long version number is wider than a phone. */
    :global(:is([torph-root], [torph-text])) {
      white-space: pre-wrap;
    }
  }

  p:has(:global(.spinner)) {
    display: flex;
    gap: 0.5rem;

    /* The ring stands next to the first line. */
    :global(.spinner) {
      margin-block-start: calc((1lh - 1em) / 2);
    }
  }
</style>
