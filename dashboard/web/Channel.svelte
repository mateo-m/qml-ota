<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";

  import Activity from "./Activity.svelte";
  import { channelQuery, countToday, findPrevious, type Release } from "./channel.ts";
  import Devices from "./Devices.svelte";
  import DropArea from "./DropArea.svelte";
  import Failed from "./Failed.svelte";
  import type { Folder } from "./folder.ts";
  import { formatDevices } from "./format.ts";
  import Icon from "./Icon.svelte";
  import Live from "./Live.svelte";
  import PageHeader from "./PageHeader.svelte";
  import Skeleton from "./Skeleton.svelte";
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
    | { readonly tray: "off" };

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
  {const { live, served, versions, role } = $derived(channel.data)}
  {const newest = $derived(versions[0])}
  {const previous = $derived(findPrevious(channel.data))}
  {const failed = $derived(live ? countToday(channel.data, live.version, "failed") : 0)}
  {const canMakeLive = $derived(role.abilities.includes("make-live"))}
  {const canUpload = $derived(role.abilities.includes("upload"))}
  {const canStart = $derived(!live && newest !== undefined && canMakeLive)}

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

    <Live channel={channel.data}>
      {#if live && role.abilities.includes("turn-off")}
        <button class="button" onclick={() => (open = { tray: "off" })}>Turn off updates</button>
      {/if}
      {#if canStart && newest}
        <button class="button primary" onclick={() => makeLive(newest)}>Make {newest.version} live</button>
      {/if}
    </Live>
    <Versions
      channel={channel.data}
      onopen={(release) => (open = { tray: "version", release, isSure: false })}
      onmakelive={makeLive}
    />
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
  {:else if open?.tray === "off"}
    <TurnOff name={channel.data.name} onclose={close} />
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
