<script lang="ts">
  import { type Folder, readDropped } from "./folder.ts";
  import Icon from "./Icon.svelte";

  type Props = { name: string; isOff: boolean; ondrop: (folder: Folder) => void };

  const { name, isOff, ondrop }: Props = $props();

  // Each element under the pointer sends its own enter and leave.
  let depth = $state(0);

  /** The person can drop another folder while the browser still reads a large one. */
  let dropped: DataTransfer | null = null;

  const hasFiles = (event: DragEvent) => !isOff && (event.dataTransfer?.types.includes("Files") ?? false);

  const dragOver = (event: DragEvent) => {
    // A field that takes the files did this already.
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    // Without this, the browser opens the files in place of the page, and that stops an upload.
    if (isOff) event.dataTransfer.dropEffect = "none";
  };

  const drop = async (event: DragEvent) => {
    if (!hasFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    depth = 0;

    const transfer = event.dataTransfer;

    dropped = transfer;

    const folder = await readDropped(transfer);

    // The person can also open a tray in the meantime, and it must stay.
    if (folder && dropped === transfer && !isOff) ondrop(folder);
  };
</script>

<svelte:window
  ondragenter={(event) => {
    if (hasFiles(event)) depth += 1;
  }}
  ondragleave={(event) => {
    if (hasFiles(event)) depth = Math.max(0, depth - 1);
  }}
  ondragover={dragOver}
  ondrop={drop}
/>

<div class={{ shown: depth > 0 }} aria-hidden="true">
  <p><Icon name="folder" />Drop the folder to upload it to {name}</p>
</div>

<style>
  div {
    position: fixed;
    z-index: var(--layer-drop);
    inset: 0.75rem;
    display: grid;
    place-items: center;
    border: 2px dashed var(--primary);
    border-radius: var(--radius-tray);
    background: color-mix(in oklch, transparent, var(--page) 88%);
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transition:
      opacity 160ms var(--ease-out),
      visibility 160ms;

    &.shown {
      opacity: 1;
      visibility: visible;
    }
  }

  p {
    display: flex;
    gap: 0.625rem;
    font-size: var(--size-heading);
    font-weight: 600;
  }
</style>
