<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flip } from "svelte/animate";

  import { version } from "../../package.json" with { type: "json" };
  import { type App, appsQuery, describeAccess } from "./apps.ts";
  import CopyButton from "./CopyButton.svelte";
  import DisconnectApp from "./DisconnectApp.svelte";
  import Failed from "./Failed.svelte";
  import { formatDate } from "./format.ts";
  import HiddenHeader from "./HiddenHeader.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";

  let chosen = $state.raw<App | null>(null);

  const apps = createQuery(() => appsQuery);

  const address = `${location.origin}/mcp`;
  // It works on a computer without qml-ota, and has the same tools as this dashboard.
  const release = `https://github.com/mateo-m/qml-ota/releases/download/v${version}/qml-ota-${version}.tgz`;
  const command = `bunx --package ${release} qml-ota mcp --dashboard ${location.origin}`;
</script>

<section class="card rows" aria-labelledby="apps">
  <h2 id="apps">Apps</h2>
  <div class="intro">
    <p class="quiet">
      Let an AI agent such as Claude work with your channels. Add this address as an MCP server in its settings:
      <code translate="no">{address}</code>
    </p>
    <CopyButton text={address} label="Copy address" />
  </div>
  <div class="intro">
    <p class="quiet">
      For an agent on another computer, copy this command and add it there as an MCP server. That computer needs Bun.
      The agent then gives you a link, and you can open it on any device.
    </p>
    <CopyButton text={command} label="Copy command" />
  </div>

  {#if apps.isLoadingError}
    <Failed query={apps} />
  {:else if apps.data && apps.data.length > 0}
    <table>
      <HiddenHeader columns={["App"]} />
      <tbody>
        {#each apps.data as app (app.id)}
          <tr animate:flip={getReflow()} in:arrive out:leave>
            <td>
              <button class="open" aria-haspopup="dialog" onclick={() => (chosen = app)}>{app.name}</button>
              <div class="quiet small">
                Can {describeAccess(app.canChange).toLowerCase()} · Connected {formatDate(app.connected)}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

{#if chosen}<DisconnectApp app={chosen} onclose={() => (chosen = null)} />{/if}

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

  code {
    color: var(--text);
  }

  .open {
    overflow-wrap: anywhere;
  }
</style>
