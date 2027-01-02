<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { checkDeviceMutation, type DeviceExplanation } from "./channel.ts";
  import Explanation from "./Explanation.svelte";
  import Field from "./Field.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    /** The name of the channel. */
    name: string;
    onclose: () => void;
  };

  const { name, onclose }: Props = $props();

  /** What the person wrote, for the way back from the result. */
  let written = $state.raw({ version: "", code: "", revision: "", keys: "", failures: "" });
  let isComplete = $state(false);
  let step = $state<"device" | "result">("device");
  /** Stays after the way back, because the step still shows it while it leaves. */
  let result = $state.raw<DeviceExplanation>();

  const getTitle = ({ gets, causes }: DeviceExplanation) => {
    if (!gets) return "No update for this device";

    return causes[0]?.kind === "problem"
      ? `Version ${gets.version} can fail on this device`
      : `This device gets ${gets.version}`;
  };

  const check = createMutation(() => checkDeviceMutation(name));

  const send = (values: FormData) => {
    const read = (name: string) => getText(values, name).trim();

    written = {
      version: read("version"),
      code: read("code"),
      revision: read("revision"),
      keys: read("keys"),
      // A space at the end of this text has a meaning.
      failures: getText(values, "failures"),
    };

    const { version, code, revision, keys, failures } = written;

    check.mutate(
      {
        version,
        ...(code && { code }),
        ...(revision && { revision }),
        ...(keys && { publicKeys: keys.split(/[\s,]+/) }),
        ...(failures && { failures }),
      },
      {
        onSuccess: (explanation) => {
          result = explanation;
          step = "result";
        },
      },
    );
  };

  const goBack = () => {
    step = "device";
    check.reset();
  };
</script>

<Tray {onclose} canLeave>
  {#snippet children()}
    {#if step === "result" && result}
      <Step title={getTitle(result)} onback={goBack}>
        <Explanation explanation={result} />
      </Step>
    {:else}
      <Step title="Check a device">
        <p>Find out which version a device gets, and why. The dashboard does not save what you enter.</p>
        <Form action="Check device" sending="Checking device" mutation={check} {send}>
          <Field
            label="Installed version"
            name="version"
            value={written.version}
            autocomplete="off"
            pattern={"\\d{1,5}\\.\\d{1,5}\\.\\d{1,5}"}
            placeholder="1.0.0"
            hint="The version of the installed app, not of an update."
            problem="Use three numbers, for example 1.0.0."
          />
          <Field
            label="Device code (optional)"
            name="code"
            value={written.code}
            required={false}
            autocomplete="off"
            autocapitalize="characters"
            spellcheck={false}
            pattern={String.raw`[\s\-]*([A-Za-z0-9][\s\-]*){8}`}
            hint="Your app shows it. Rollouts and test devices need it."
            problem="Enter the 8 characters that your app shows, or nothing."
          />
          {#if isComplete}
            <Field
              label="Revision (optional)"
              name="revision"
              value={written.revision}
              required={false}
              autofocus={matchMedia("(pointer: fine)").matches}
              pattern=".*"
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              hint="From revision in your launcher, if your app sets it."
              problem=""
            />
            <Field
              label="Public keys (optional)"
              name="keys"
              value={written.keys}
              required={false}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              pattern={String.raw`\s*[A-Fa-f0-9]{64}([\s,]+[A-Fa-f0-9]{64})*\s*`}
              hint="From publicKeys in your launcher, with a space between two keys."
              problem="Enter the 64 characters of each key, or nothing."
            />
            <Field
              label="Saved failures (optional)"
              name="failures"
              value={written.failures}
              required={false}
              pattern=".*"
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              hint="The text of otaFailures in the settings of the app."
              problem=""
            />
          {:else}
            <button class="text-button" type="button" onclick={() => (isComplete = true)}>Show more fields</button>
          {/if}
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>
