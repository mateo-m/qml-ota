<script lang="ts">
  import { describeAccess } from "./apps.ts";
  import { describeAbilities, describeEntry, describePerson } from "./entries.ts";
  import Fact from "./Fact.svelte";
  import { formatExactTime } from "./format.ts";
  import type { Entry } from "./log.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = { entry: Entry; onclose: () => void };

  const { entry, onclose }: Props = $props();

  const abilities = $derived(describeAbilities(entry));
</script>

<Tray {onclose}>
  {#snippet children(close)}
    <Step title={describeEntry(entry)} main={{ label: "Done", onclick: close }}>
      <dl>
        <Fact name="Time">{formatExactTime(entry.at)}</Fact>
        <Fact name="Person">{describePerson(entry)}</Fact>
        {#if entry.email}<Fact name="Email">{entry.email}</Fact>{/if}
        {#if entry.organization}<Fact name="Organization">{entry.organization}</Fact>{/if}
        {#if entry.browser}<Fact name="Browser">{entry.browser}</Fact>{/if}
        {#if entry.address}<Fact name="IP address">{entry.address}</Fact>{/if}
        {#if abilities}<Fact name="The role can">{abilities}</Fact>{/if}
        {#if entry.action === "app-connected"}<Fact name="The app can">{describeAccess(entry.detail === "change")}</Fact
          >{/if}
        {#if entry.revision}<Fact name="Revision"><code translate="no">{entry.revision}</code></Fact>{/if}
      </dl>
    </Step>
  {/snippet}
</Tray>
