<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import { type Channel, getNextVersion, hasSigned, uploadMutation } from "./channel.ts";
  import Field from "./Field.svelte";
  import { findProblem, type Folder } from "./folder.ts";
  import FolderField from "./FolderField.svelte";
  import { getText } from "./form.ts";
  import Form from "./Form.svelte";
  import { formatFiles } from "./format.ts";
  import MakeLive from "./MakeLive.svelte";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    channel: Channel;
    /** The folder that the person dropped on the page. */
    folder: Folder | null;
    onclose: () => void;
  };

  const { channel, folder: dropped, onclose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let folder = $state.raw(dropped);
  // svelte-ignore state_referenced_locally
  let problem = $state(dropped && findProblem(dropped));

  // The list gets the new version while the tray is open, and the text in the field must stay.
  // svelte-ignore state_referenced_locally
  const newest = channel.versions[0]?.version;

  const upload = createMutation(() => uploadMutation(channel.name));

  const send = (values: FormData) => {
    problem = findProblem(folder);
    if (!folder || problem) return;

    upload.mutate({
      version: getText(values, "version"),
      paths: folder.items.map(({ path }) => path),
      files: folder.items.map(({ file }) => file),
    });
  };
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if upload.status !== "success"}
      <Step title="Upload version">
        <Form
          action={folder ? `Upload ${formatFiles(folder.items.length)}` : "Upload"}
          sending="Uploading"
          mutation={upload}
          {send}
        >
          <FolderField
            {folder}
            {problem}
            onchoose={(chosen) => {
              folder = chosen;
              problem = findProblem(chosen);
            }}
          />
          <Field
            label="Version number"
            name="version"
            autocomplete="off"
            pattern={"\\d{1,5}\\.\\d{1,5}\\.\\d{1,5}"}
            value={newest && getNextVersion(newest)}
            placeholder="1.0.0"
            hint={newest ? `The newest version here is ${newest}.` : "Three numbers, for example 1.0.0."}
            problem="Use three numbers, for example 1.0.0."
          />
          {#if hasSigned(channel)}
            <p class="quiet small">
              A version that you upload here is not signed. To sign one, publish it from the computer that has the key.
            </p>
          {/if}
        </Form>
      </Step>
    {:else if channel.role.abilities.includes("make-live")}
      <Step title="{upload.data.version} is uploaded" other={{ label: "Not now", onclick: close }}>
        <MakeLive {channel} release={upload.data} onsuccess={close} />
      </Step>
    {:else}
      <Step title="{upload.data.version} is uploaded" main={{ label: "Done", onclick: close }}>
        <p>Devices do not get it yet. Ask a person whose role can make versions live.</p>
      </Step>
    {/if}
  {/snippet}
</Tray>
