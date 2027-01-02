<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Avatar from "./Avatar.svelte";
  import FileField from "./FileField.svelte";
  import Form from "./Form.svelte";
  import {
    type Picture,
    type PictureOwner,
    readPicture,
    removePictureMutation,
    savePictureMutation,
  } from "./picture.ts";
  import Step from "./Step.svelte";
  import Tray from "./Tray.svelte";

  type Props = {
    owner: PictureOwner;
    name: string;
    /** The id of the picture that the owner has now. */
    picture: string | null;
    onclose: () => void;
  };

  const { owner, name, picture: last, onclose }: Props = $props();

  // The owner has the new picture before the tray is gone, and its texts must not change for the last frames.
  // svelte-ignore state_referenced_locally
  const picture = last;

  let isRemoving = $state(false);
  let chosen = $state.raw<Picture | null>(null);
  let problem = $state<string | null>(null);

  const save = createMutation(() => savePictureMutation(owner));
  const remove = createMutation(() => removePictureMutation(owner));

  let reads = 0;
  let reading = Promise.resolve();
  let isWaiting = false;

  const choose = async (file: File | undefined) => {
    if (!file) return;

    const read = ++reads;
    const result = await readPicture(file, owner).catch((error: Error) => error);

    // A large picture can be ready after the one that the person chose next.
    if (read !== reads) return;

    save.reset();
    chosen = result instanceof Error ? null : result;
    problem = result instanceof Error ? result.message : null;
  };

  /** The preview can still show the picture that the next one replaces. */
  const waitForLast = async () => {
    for (let read; read !== reading;) {
      read = reading;
      await read;
    }
  };
</script>

<Tray {onclose}>
  {#snippet children(close)}
    {#if isRemoving}
      <Step
        title="Remove the picture?"
        onback={() => (isRemoving = false)}
        other={{ label: "Keep picture", onclick: close }}
      >
        <p>The first letters of {name} take its place.</p>
        <Form
          action="Remove picture"
          sending="Removing picture"
          tone="danger"
          mutation={remove}
          send={() => remove.mutate(undefined, { onSuccess: close })}
        />
      </Step>
    {:else}
      <Step
        title={picture === null ? "Add a picture" : "Change the picture"}
        other={picture === null ? undefined : { label: "Remove picture", onclick: () => (isRemoving = true) }}
      >
        <div class="preview">
          <Avatar {name} picture={chosen?.address ?? picture} kind={owner.kind} size="large" />
        </div>
        <Form
          action="Save picture"
          sending="Saving picture"
          mutation={save}
          send={async () => {
            if (isWaiting) return;
            isWaiting = true;
            await waitForLast();
            isWaiting = false;

            if (chosen) save.mutate(chosen.file, { onSuccess: close });
            else problem ??= "Choose a picture first.";
          }}
        >
          <FileField
            label={chosen ? "Choose another picture" : "Choose a picture"}
            hint="PNG, JPEG, WebP or SVG"
            dropHint=", or drop it here"
            icon="picture"
            isFull={false}
            {problem}
            accept="image/*"
            ondrop={({ files }) => (reading = choose(files[0]))}
            onchange={({ currentTarget }) => (reading = choose(currentTarget.files?.[0]))}
          />
        </Form>
      </Step>
    {/if}
  {/snippet}
</Tray>

<style>
  .preview {
    display: grid;
    justify-items: center;
  }
</style>
