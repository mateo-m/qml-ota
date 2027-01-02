<script lang="ts">
  import Spinner from "./Spinner.svelte";
</script>

<main>
  <p class="quiet" role="status"><Spinner />Loading</p>
</main>

<style>
  main {
    display: grid;
    place-items: center;
    min-block-size: 100dvb;
  }

  /* A fast answer shows nothing of it. */
  p {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    opacity: 0;
    animation: appear 200ms ease 300ms forwards;
  }

  @keyframes appear {
    to {
      opacity: 1;
    }
  }
</style>
