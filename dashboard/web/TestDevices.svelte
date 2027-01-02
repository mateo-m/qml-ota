<script lang="ts">
  import { flip } from "svelte/animate";

  import { type Channel, getTargetName, type TestDevice } from "./channel.ts";
  import EditTestDevice from "./EditTestDevice.svelte";
  import HiddenHeader from "./HiddenHeader.svelte";
  import Icon from "./Icon.svelte";
  import { arrive, getReflow, leave } from "./motion.ts";

  type Props = { channel: Channel };

  const { channel }: Props = $props();

  /** `null` is a new device. */
  let chosen = $state.raw<TestDevice | null | undefined>(undefined);

  const canEdit = $derived(channel.role.abilities.includes("make-live"));
  const canAdd = $derived(canEdit && (channel.versions.length > 0 || channel.others.length > 0));
</script>

{#if canAdd || channel.devices.length > 0}
  <section class="card rows" aria-labelledby="test-devices">
    <h2 id="test-devices">Test devices</h2>
    <div class="intro">
      <p class="quiet">Choose what a single device gets. It does not matter which version is live.</p>
      {#if canAdd}
        <button class="button" onclick={() => (chosen = null)}><Icon name="screen" />Add a test device</button>
      {/if}
    </div>
    {#if channel.devices.length > 0}
      <table>
        <HiddenHeader columns={["Test device"]} />
        <tbody>
          {#each channel.devices as device (device.code)}
            <tr animate:flip={getReflow()} in:arrive out:leave>
              <td>
                {#if canEdit}
                  <button class="open" aria-haspopup="dialog" onclick={() => (chosen = device)}
                    >{device.name ?? device.code}</button
                  >
                {:else}
                  <span class="name">{device.name ?? device.code}</span>
                {/if}
                <div class="quiet small">
                  Gets {getTargetName(channel, device)}{#if device.name !== null}{" · "}<span translate="no"
                      >{device.code}</span
                    >{/if}
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <p class="quiet small">
        Your app has to show its device code. For this, add <code translate="no">property string otaDevice</code> to the
        <code>settings</code> of your launcher, and call <code translate="no">showDeviceCode()</code> of its
        <code>UpdateLoader</code>.
      </p>
    {/if}
  </section>
{/if}

{#if chosen !== undefined}
  <EditTestDevice {channel} device={chosen} onclose={() => (chosen = undefined)} />
{/if}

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

  .name {
    font-weight: 500;
  }
</style>
