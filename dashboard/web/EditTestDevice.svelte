<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { NAME } from "../shared/limits.ts";
  import {
    type Channel,
    describeRelease,
    getTargetName,
    removeDeviceMutation,
    saveDeviceMutation,
    type TestDevice,
  } from "./channel.ts";
  import ChoiceField from "./ChoiceField.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    channel: Channel;
    /** `null` for a new device. */
    device: TestDevice | null;
    onclose: () => void;
  };

  const { channel, device, onclose }: Props = $props();

  const SHOWN = 3;

  /** The choice that changes nothing. */
  const SAME = "same";

  let isRemoving = $state(false);
  let isComplete = $state(false);

  const save = createMutation(() => saveDeviceMutation(channel.name));
  const remove = createMutation(() => removeDeviceMutation(channel.name));

  const isTarget = ({ revision }: { revision: string }) =>
    device !== null && "revision" in device && device.revision === revision;

  const others = $derived(
    channel.others.filter(({ address }) => !(device && "channel" in device && device.channel === address)),
  );
  const versions = $derived(channel.versions.filter((release) => !isTarget(release)));
  const choices = $derived([
    ...(device ? [{ value: SAME, name: getTargetName(channel, device), hint: "This device gets it now." }] : []),
    ...others.map(({ name }) => ({
      value: `channel ${name}`,
      name: `Updates of ${name}`,
      hint: "The device follows the other channel.",
    })),
    ...(isComplete ? versions : versions.slice(0, SHOWN)).map((release) => ({
      value: `revision ${release.revision}`,
      name: release.version,
      hint: describeRelease(channel, release),
    })),
  ]);

  const readTarget = (choice: string) => {
    const [kind, value = ""] = choice.split(" ");

    if (kind === "channel") return { channel: value };

    return kind === "revision" ? { revision: value } : undefined;
  };

  const send = (values: FormData, close: () => void) => {
    const code = device?.code ?? getText(values, "code").trim();
    const target = readTarget(getText(values, "target"));

    save.mutate({ code, name: getText(values, "name").trim(), ...(target && { target }) }, { onSuccess: close });
  };
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isRemoving && device}
      <Step
        title="Remove {device.name ?? device.code}?"
        onback={() => (isRemoving = false)}
        other={{ label: "Keep test device", onclick: close }}
      >
        <p>At its next start, this device gets the same updates as all other devices.</p>
        <Form
          action="Remove test device"
          sending="Removing test device"
          tone="danger"
          mutation={remove}
          send={() => remove.mutate(device.code, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step
        title={device ? (device.name ?? device.code) : "Add a test device"}
        other={device ? { label: "Remove test device", onclick: () => (isRemoving = true) } : undefined}
      >
        <Form
          action={device ? "Save test device" : "Add test device"}
          sending={device ? "Saving test device" : "Adding test device"}
          mutation={save}
          send={(values) => send(values, close)}
        >
          {#if device}
            <Field label="Device code" value={device.code} readonly problem="" />
          {:else}
            <Field
              label="Device code"
              name="code"
              autocomplete="off"
              autocapitalize="characters"
              spellcheck={false}
              pattern={String.raw`[\s\-]*([A-Za-z0-9][\s\-]*){8}`}
              hint="The 8 characters that your app shows."
              problem="Enter the 8 characters that your app shows."
            />
          {/if}
          <Field
            label="Name"
            name="name"
            value={device?.name ?? undefined}
            autocomplete="off"
            maxlength={NAME.maxLength}
            hint="Only people in this dashboard see it."
            problem="Enter a name for the device."
          />
          <div class="target">
            <ChoiceField label="What it gets" name="target" value={choices[0]?.value ?? ""} {choices} />
            {#if !isComplete && versions.length > SHOWN}
              <button class="text-button" type="button" onclick={() => (isComplete = true)}>Show all versions</button>
            {/if}
          </div>
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .target {
    display: grid;
    gap: 0.375rem;
  }
</style>
