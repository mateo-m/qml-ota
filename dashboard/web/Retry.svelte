<script lang="ts">
  import Problem from "./Problem.svelte";
  import Spinner from "./Spinner.svelte";

  type Props = {
    query: { readonly error: Error | null; readonly isFetching: boolean; readonly refetch: () => unknown };
  };

  const { query }: Props = $props();
</script>

<Problem error={query.error} />
<button class="button" aria-disabled={query.isFetching} onclick={() => query.refetch()}>
  {#if query.isFetching}<Spinner />{/if}
  Try again
</button>
