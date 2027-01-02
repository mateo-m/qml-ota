<script lang="ts">
  import FileField from "./FileField.svelte";
  import { type Folder, readChosen, readDropped } from "./folder.ts";
  import { formatFiles } from "./format.ts";

  type Props = { folder: Folder | null; problem: string | null; onchoose: (folder: Folder | null) => void };

  const { folder, problem, onchoose }: Props = $props();

  /** The person can choose another folder while the browser still reads a large one. */
  let dropped: DataTransfer | null = null;
</script>

<FileField
  label={folder ? folder.name || formatFiles(folder.items.length) : "Choose a folder"}
  hint={folder ? `${formatFiles(folder.items.length)}. Choose another folder` : "The one with your QML files"}
  dropHint=", or drop it here"
  icon="folder"
  isFull={folder !== null}
  {problem}
  note={folder && folder.left > 0 ? `${formatFiles(folder.left)} left out, because the name starts with a dot.` : null}
  webkitdirectory
  multiple
  ondrop={async (transfer) => {
    dropped = transfer;

    const reading = readDropped(transfer);

    // An upload in the meantime must not send the folder that this one replaces.
    onchoose(null);

    const found = await reading;

    if (dropped === transfer) onchoose(found);
  }}
  onchange={({ currentTarget }) => {
    const chosen = readChosen(currentTarget.files ?? []);

    if (!chosen) return;
    dropped = null;
    onchoose(chosen);
  }}
/>
