<script lang="ts">
  import { createCopy } from "./copy.svelte.ts";
  import Morph from "./Morph.svelte";

  type Props = {
    text: string;
    /** What the button copies, such as "Copy link". */
    label: string;
  };

  const { text, label }: Props = $props();

  const copy = createCopy(() => ({ text, label }));
</script>

<button class="button" type="button" onclick={copy.onclick}>
  <Morph text={copy.label} />
  <span class="hidden-label" role="status">{copy.message}</span>
</button>
