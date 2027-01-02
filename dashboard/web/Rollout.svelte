<script lang="ts">
  import type { Snippet } from "svelte";

  import { type Channel, countToday } from "./channel.ts";
  import { formatDevices } from "./format.ts";

  type Props = {
    channel: Channel;
    rollout: NonNullable<Channel["rollout"]>;
    /** The buttons that change the rollout. */
    children: Snippet;
  };

  const { channel, rollout, children }: Props = $props();

  const opened = $derived(countToday(channel, rollout.version, "opened"));
</script>

<section class="card" aria-labelledby="rollout">
  <div>
    <h2 id="rollout">Rollout of {rollout.version} to {rollout.share}% of the devices</h2>
    <p class="quiet">
      {opened > 0 ? `${formatDevices(opened)} opened it today.` : "These devices get it at their next start."}
      The others get {channel.live?.version ?? "their installed version"}.
    </p>
  </div>
  <div class="actions">{@render children()}</div>
</section>

<style>
  section {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem 1.25rem;
  }

  h2 {
    margin-block-end: 0.25rem;
    font-variant-numeric: tabular-nums;
  }
</style>
