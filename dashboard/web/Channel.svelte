<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";

  import Activity from "./Activity.svelte";
  import CheckDevice from "./CheckDevice.svelte";
  import { channelQuery, countToday, findPrevious, type Release } from "./channel.ts";
  import Devices from "./Devices.svelte";
  import DropArea from "./DropArea.svelte";
  import Failed from "./Failed.svelte";
  import type { Folder } from "./folder.ts";
  import { formatDevices } from "./format.ts";
  import Icon from "./Icon.svelte";
  import Live from "./Live.svelte";
  import PageHeader from "./PageHeader.svelte";
  import Rollout from "./Rollout.svelte";
  import Skeleton from "./Skeleton.svelte";
  import StopRollout from "./StopRollout.svelte";
  import TestDevices from "./TestDevices.svelte";
  import TurnOff from "./TurnOff.svelte";
  import Upload from "./Upload.svelte";
  import Version from "./Version.svelte";
  import Versions from "./Versions.svelte";

  type Props = {
    name: string;
    /** The address of the page with all channels, which an organization with one channel does not have. */
    overview: string | null;
  };

  const { name, overview }: Props = $props();

  type Open =
    | { readonly tray: "upload"; readonly folder: Folder | null }
    | { readonly tray: "version"; readonly release: Release; readonly isSure: boolean }
    | { readonly tray: "check" }
    | { readonly tray: "off" }
    | { readonly tray: "stop" };

  const parents = $derived(overview === null ? [] : [{ name: "Overview", href: overview }]);

  let open = $state.raw<Open | null>(null);

  const channel = createQuery(() => channelQuery(name));

  const close = () => {
    open = null;
  };
  const makeLive = (release: Release) => {
    open = { tray: "version", release, isSure: true };
  };
</script>

<svelte:head><title>{name} · Updates</title></svelte:head>

{#if channel.status === "pending"}
  <PageHeader title={name} {parents} isChannel />
  <Skeleton label="Loading {name}" cards={[9, 16]} />
{:else if channel.data === undefined}
  <PageHeader title={name} {parents} isChannel />
  <Failed query={channel} />
{:else}
  {const { live, rollout, served, versions, role } = $derived(channel.data)}
  {const newest = $derived(versions[0])}
  {const previous = $derived(findPrevious(channel.data))}
  {const failed = $derived(live ? countToday(channel.data, live.version, "failed") : 0)}
  {const failedRollout = $derived(rollout ? countToday(channel.data, rollout.version, "failed") : 0)}
  {const candidate = $derived(versions.find(({ revision }) => revision === rollout?.revision))}
  {const canMakeLive = $derived(role.abilities.includes("make-live"))}
  {const canUpload = $derived(role.abilities.includes("upload"))}
  {const canStart = $derived(!live && !rollout && newest !== undefined && canMakeLive)}

  <PageHeader title={name} {parents} isChannel>
    {#if canUpload}
      <button class={["button", { primary: !canStart }]} onclick={() => (open = { tray: "upload", folder: null })}
        ><Icon name="upload" />Upload version</button
      >
    {/if}
  </PageHeader>

  <div class="panels">
    {#if served.status === "error"}
      <p class="notice" role="status">
        <Icon name="warning" />
        <span>Devices cannot get updates from {new URL(channel.data.address).host}. {served.reason}</span>
      </p>
    {/if}
    {#if live && failed > 0}
      <div class="notice">
        <Icon name="warning" />
        <p>{formatDevices(failed)} could not open {live.version} today and went back to the installed version.</p>
        {#if previous && canMakeLive}
          <button class="button" onclick={() => makeLive(previous)}>Go back to {previous.version}</button>
        {/if}
      </div>
    {/if}
    {#if rollout && failedRollout > 0}
      <div class="notice">
        <Icon name="warning" />
        <p>
          {formatDevices(failedRollout)} could not open {rollout.version} today and went back to {live?.version ??
            "the installed version"}.
        </p>
        {#if canMakeLive}
          <button class="button" onclick={() => (open = { tray: "stop" })}>Stop rollout</button>
        {/if}
      </div>
    {/if}

    <Live channel={channel.data}>
      <button class="button" onclick={() => (open = { tray: "check" })}><Icon name="screen" />Check a device</button>
      {#if (live || rollout) && role.abilities.includes("turn-off")}
        <button class="button" onclick={() => (open = { tray: "off" })}>Turn off updates</button>
      {/if}
      {#if canStart && newest}
        <button class="button primary" onclick={() => makeLive(newest)}>Make {newest.version} live</button>
      {/if}
    </Live>
    {#if rollout}
      <Rollout channel={channel.data} {rollout}>
        {#if canMakeLive}
          <button class="button" onclick={() => (open = { tray: "stop" })}>Stop rollout</button>
          {#if candidate}
            <button class="button" onclick={() => makeLive(candidate)}>Change rollout</button>
          {/if}
        {/if}
      </Rollout>
    {/if}
    <Versions
      channel={channel.data}
      onopen={(release) => (open = { tray: "version", release, isSure: false })}
      onmakelive={makeLive}
    />
    <TestDevices channel={channel.data} />
    <Devices channel={channel.data} />
    <Activity activity={channel.data.activity} />
  </div>

  {#if canUpload}
    <DropArea {name} isOff={open !== null} ondrop={(folder) => (open = { tray: "upload", folder })} />
  {/if}

  {#if open?.tray === "upload"}
    <Upload channel={channel.data} folder={open.folder} onclose={close} />
  {:else if open?.tray === "version"}
    <Version channel={channel.data} release={open.release} isSure={open.isSure} onclose={close} />
  {:else if open?.tray === "check"}
    <CheckDevice {name} onclose={close} />
  {:else if open?.tray === "off"}
    <TurnOff channel={channel.data} onclose={close} />
  {:else if open?.tray === "stop"}
    <StopRollout channel={channel.data} onclose={close} />
  {/if}
{/if}

<style>
  .notice {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    border: 1px solid var(--warning-line);
    border-radius: var(--radius-card);
    min-block-size: 3rem;
    color: var(--warning);
    background: var(--warning-fill);

    > :global(svg) {
      @media (width < 36rem) {
        align-self: start;
      }
    }

    p {
      flex: 1;
    }

    .button {
      color: var(--text);
    }

    @media (width < 36rem) {
      flex-wrap: wrap;
      padding-inline: 0.75rem;

      .button {
        inline-size: 100%;
      }
    }
  }
</style>
