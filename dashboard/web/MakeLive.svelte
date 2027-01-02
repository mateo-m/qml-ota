<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type Channel, makeLiveMutation, type Release } from "./channel.ts";
  import ChoiceField from "./ChoiceField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Icon from "./Icon.svelte";

  type Props = { channel: Channel; release: Release; onsuccess: () => void };

  const { channel, release, onsuccess }: Props = $props();

  const FIRST_SHARE = 10;

  const makeLive = createMutation(() => makeLiveMutation(channel.name));

  // The new version becomes the live one while the tray closes, and the text must not change then.
  // svelte-ignore state_referenced_locally
  const { live, rollout } = channel;
  // svelte-ignore state_referenced_locally
  const isInRollout = rollout?.revision === release.revision;
  // All devices have these files already, so no part of them can get something new.
  // svelte-ignore state_referenced_locally
  const canShare = live?.revision !== release.revision;
  const before = live?.version ?? (rollout ? "Installed" : "Off");
  const share = String(isInRollout ? rollout.share : FIRST_SHARE);

  let devices = $state(isInRollout ? "part" : "all");

  const isPart = $derived(devices === "part");
  const action = $derived.by(() => {
    if (!isPart) return `Make ${release.version} live`;

    return isInRollout ? "Change rollout" : "Start rollout";
  });
</script>

<Form
  {action}
  sending={isInRollout && isPart ? "Changing rollout" : "Checking all files"}
  mutation={makeLive}
  send={(values) =>
    makeLive.mutate(
      { revision: release.revision, share: isPart ? Number(getText(values, "share")) : 100 },
      { onSuccess: onsuccess },
    )}
>
  <p class="change" translate="no">
    <span class="quiet"><span class="hidden-label">From</span> {before}</span>
    <span class="quiet"><Icon name="next" /></span>
    <span><span class="hidden-label">to</span> {release.version}</span>
  </p>
  {#if canShare}
    <ChoiceField
      label="Who gets it"
      name="devices"
      value={devices}
      choices={[
        { value: "all", name: "All devices", hint: "It becomes the live version." },
        { value: "part", name: "A part of the devices", hint: "Start small, and raise the percentage later." },
      ]}
      onchoose={(choice) => (devices = choice)}
    />
  {/if}
  {#if isPart}
    <Field
      label="Percentage of devices"
      name="share"
      value={share}
      inputmode="numeric"
      autocomplete="off"
      pattern={"[1-9]\\d?"}
      hint="A whole number from 1 to 99."
      problem="Enter a whole number from 1 to 99."
    />
    <p>
      These devices get {release.version} at their next start. The others get {live?.version ??
        "their installed version"}. Only apps with <code translate="no">property string otaDevice</code> in the
      <code>settings</code> of their launcher take part.
    </p>
  {:else}
    <p>
      Devices get {release.version} at their next start. A device with a higher installed version keeps its own.
    </p>
  {/if}
  {#if rollout && !isInRollout}
    <p class="warning">This ends the rollout of {rollout.version}.</p>
  {/if}
  {#if !release.isSigned && channel.hasSigned}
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
