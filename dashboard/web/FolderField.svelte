<script lang="ts">
  import FileField from "./FileField.svelte";
  import { type Folder, readChosen, readDropped } from "./folder.ts";
  import { formatFiles } from "./format.ts";

  type Props = { folder: Folder | null; problem: string | null; onchoose: (folder: Folder | null) => void };

  const { folder, problem, onchoose }: Props = $props();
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
  ondrop={async (transfer) => onchoose(await readDropped(transfer))}
  onchange={({ currentTarget }) => {
    const chosen = readChosen(currentTarget.files ?? []);

    if (chosen) onchoose(chosen);
  }}
/>
