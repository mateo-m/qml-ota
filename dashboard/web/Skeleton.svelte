<script lang="ts">
  type Props = {
    /** What the page waits for, for a person who does not see it. */
    label: string;
    /** The height of each panel that comes, in `rem`. */
    cards: readonly number[];
  };

  const { label, cards }: Props = $props();
</script>

<p class="hidden-label" role="status">{label}</p>
<div class="panels" aria-hidden="true">
  {#each cards as height, index (index)}<div class="card" style:block-size="{height}rem"></div>{/each}
</div>

<style>
  /* A fast answer shows no placeholder at all. */
  .card {
    opacity: 0;
    animation:
      appear 200ms ease 200ms forwards,
      wait 1.6s ease-in-out 400ms infinite alternate;

    @media (prefers-reduced-motion: reduce) {
      animation: appear 200ms ease 200ms forwards;
    }
  }

  @keyframes appear {
    to {
      opacity: 1;
    }
  }

  @keyframes wait {
    from {
      opacity: 1;
    }

    to {
      opacity: 0.55;
    }
  }
</style>
