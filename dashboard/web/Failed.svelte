<script lang="ts">
  import type { ComponentProps } from "svelte";

  import Retry from "./Retry.svelte";

  const { query }: ComponentProps<typeof Retry> = $props();
</script>

<div class="card"><Retry {query} /></div>
