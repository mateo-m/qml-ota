<!-- The column names of a table that explains itself, for people who hear the page. -->
<script lang="ts">
  type Props = { columns: readonly string[] };

  const { columns }: Props = $props();
</script>

<thead>
  <tr>
    {#each columns as column (column)}<th scope="col"><span class="hidden-label">{column}</span></th>{/each}
  </tr>
</thead>

<style>
  th {
    position: relative;
    padding-block: 0;
  }
</style>
