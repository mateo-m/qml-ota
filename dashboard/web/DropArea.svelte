<script lang="ts">
  import { type Folder, readDropped } from "./folder.ts";
  import Icon from "./Icon.svelte";

  type Props = { name: string; isOff: boolean; ondrop: (folder: Folder) => void };

  const { name, isOff, ondrop }: Props = $props();

  // Each element under the pointer sends its own enter and leave.
  let depth = $state(0);

  const hasFiles = (event: DragEvent) => !isOff && (event.dataTransfer?.types.includes("Files") ?? false);

  const drop = async (event: DragEvent) => {
    if (!hasFiles(event) || !event.dataTransfer) return;
    event.preventDefault();
    depth = 0;

    const folder = await readDropped(event.dataTransfer);

    if (folder) ondrop(folder);
  };
</script>

<svelte:window
  ondragenter={(event) => {
    if (hasFiles(event)) depth += 1;
  }}
  ondragleave={(event) => {
    if (hasFiles(event)) depth = Math.max(0, depth - 1);
  }}
  ondragover={(event) => {
    if (hasFiles(event)) event.preventDefault();
  }}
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
