<script lang="ts">
  import { type Channel, countToday, findUpload, getStatus, isLive, type Release } from "./channel.ts";
  import Fact from "./Fact.svelte";
  import { formatNumber, formatTime } from "./format.ts";
  import MakeLive from "./MakeLive.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    channel: Channel;
    release: Release;
    /** Opens the tray at its last step, for a button that already says what it does. */
    isSure: boolean;
    onclose: () => void;
  };

  const { channel, release, isSure, onclose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let step = $state<"details" | "live">(isSure ? "live" : "details");

  const upload = $derived(findUpload(channel, release));
  const status = $derived(getStatus(channel, release));
  // The title must not change while the tray closes.
  // svelte-ignore state_referenced_locally
  const title =
    channel.rollout?.revision === release.revision
      ? `Change the rollout of ${release.version}?`
      : `Make ${release.version} live?`;
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if step === "live"}
      <Step {title} onback={isSure ? undefined : () => (step = "details")}>
        <MakeLive {channel} {release} onsuccess={close} />
      </Step>
    {:else}
      <Step
        title={release.version}
        main={!isLive(channel, release) && channel.role.abilities.includes("make-live")
          ? { label: "Make live", onclick: () => (step = "live") }
          : undefined}
      >
        <dl>
          <Fact name="Status"
            >{#if status}<span class="badge good">{status}</span>{:else}Not live{/if}</Fact
          >
          {#if upload}
            <Fact name="Uploaded">{formatTime(upload.at)}{upload.person ? ` by ${upload.person}` : ""}</Fact>
          {/if}
          {#if channel.hasSigned}
            <Fact name="Signature">{release.isSigned ? "Signed" : "Not signed"}</Fact>
          {/if}
          <Fact name="Opened today">{formatNumber(countToday(channel, release.version, "opened"))}</Fact>
          <Fact name="Failed today">{formatNumber(countToday(channel, release.version, "failed"))}</Fact>
          <Fact name="Revision"><code translate="no">{release.revision}</code></Fact>
        </dl>
      </Step>
    {/if}
  {/snippet}
</Tray>
