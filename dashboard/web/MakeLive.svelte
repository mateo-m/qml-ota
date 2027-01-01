<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type Channel, hasSigned, makeLiveMutation, type Release } from "./channel.ts";
  import Form from "./Form.svelte";
  import Icon from "./Icon.svelte";

  type Props = { channel: Channel; release: Release; onsuccess: () => void };

  const { channel, release, onsuccess }: Props = $props();

  const makeLive = createMutation(() => makeLiveMutation(channel.name));

  // The new version becomes the live one while the tray closes, and the text must not change then.
  // svelte-ignore state_referenced_locally
  const before = channel.live?.version ?? "Off";
</script>

<Form
  action="Make {release.version} live"
  sending="Checking all files"
  mutation={makeLive}
  send={() => makeLive.mutate(release.revision, { onSuccess: onsuccess })}
>
  <p class="change" translate="no">
    <span class="quiet"><span class="hidden-label">From</span> {before}</span>
    <span class="quiet"><Icon name="next" /></span>
    <span><span class="hidden-label">to</span> {release.version}</span>
  </p>
  <p>
    Devices get {release.version} at their next start. A device with a higher installed version keeps its own.
  </p>
  {#if !release.isSigned && hasSigned(channel)}
    <p class="warning">
      {release.version} is not signed. Devices that open only signed updates go back to their installed version.
    </p>
  {/if}
</Form>

<style>
  .change {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: linear-gradient(to right in oklab, transparent 30%, var(--wash-live));
    font-size: var(--size-name);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    text-align: center;

    &:dir(rtl) {
      background: linear-gradient(to left in oklab, transparent 30%, var(--wash-live));
    }
  }
</style>
