<script lang="ts">
  import { flip } from "svelte/animate";

  import { type Channel, findUpload, type Release } from "./channel.ts";
  import { formatAgo } from "./format.ts";
  import { arrive, getReflow } from "./motion.ts";
  import HiddenHeader from "./HiddenHeader.svelte";

  type Props = { channel: Channel; onopen: (release: Release) => void; onmakelive: (release: Release) => void };

  const { channel, onopen, onmakelive }: Props = $props();

  const SHOWN = 4;

  let isComplete = $state(false);

  const shown = $derived(isComplete ? channel.versions : channel.versions.slice(0, SHOWN));
  const canMakeLive = $derived(channel.role.abilities.includes("make-live"));

  const describeUpload = (release: Release) => {
    const upload = findUpload(channel, release);

    return upload && `Uploaded ${formatAgo(upload.at)}${upload.person ? ` by ${upload.person}` : ""}`;
  };
</script>

<section class="card rows" aria-labelledby="versions">
  <h2 id="versions">Versions</h2>

  {#if channel.versions.length === 0 && channel.unnamed === 0}
    <p class="quiet">
      {channel.role.abilities.includes("upload")
        ? "Nothing is uploaded yet. Upload a folder with your QML files, and then make it live."
        : "Nothing is uploaded yet."}
    </p>
  {/if}

  {#if channel.versions.length > 0}
    <table>
      <HiddenHeader columns={canMakeLive ? ["Version", "Action"] : ["Version"]} />
      <tbody>
        {#each shown as release (release.revision)}
          {const isLive = $derived(release.revision === channel.live?.revision)}
          {const upload = $derived(describeUpload(release))}
          <tr animate:flip={getReflow()} in:arrive>
            <td>
              <button class="open" aria-haspopup="dialog" onclick={() => onopen(release)}>{release.version}</button>
              {#if isLive}<span class="badge good">Live</span>{/if}
              {#if upload}<div class="quiet small">{upload}</div>{/if}
            </td>
            {#if canMakeLive}
              <td class="number action">
                {#if !isLive}
                  <button class="button small" onclick={() => onmakelive(release)}>
                    Make live<span class="hidden-label">: {release.version}</span>
                  </button>
                {/if}
              </td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
    {#if shown.length < channel.versions.length}
      <button class="show-all" onclick={() => (isComplete = true)}>Show all {channel.versions.length} versions</button>
    {/if}
  {/if}

  {#if channel.unnamed > 0}
    <p class="quiet small">
      {channel.unnamed === 1
        ? "1 older version is not in this list. An older qml-ota published it without the version number."
        : `${channel.unnamed} older versions are not in this list. An older qml-ota published them without the version number.`}
    </p>
  {/if}
</section>

<style>
  section {
    container-type: inline-size;
  }

  .badge {
    margin-inline-start: 0.5rem;
  }

  /* The row opens the version, which has the same button. */
  @media (hover: hover) and (pointer: fine) {
    tr:not(:hover, :focus-within) .button {
      opacity: 0;
    }
  }

  @container (inline-size < 30rem) {
    .action .button {
      display: none;
    }
  }
</style>
