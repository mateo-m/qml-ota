<script lang="ts">
  import type { Snippet } from "svelte";

  import icon from "./icon.svg";

  type Props = { title: string; children: Snippet };

  const { title, children }: Props = $props();
</script>

<svelte:head><title>{title} · Updates</title></svelte:head>

<main>
  <p class="quiet" translate="no"><img src={icon} alt="" width="24" height="24" />qml-ota</p>
  <div class="card">
    <h1 tabindex="-1">{title}</h1>
    {@render children()}
  </div>
</main>

<style>
  main {
    background: radial-gradient(36rem 32rem at 50% 20rem in oklab, var(--surface), transparent);
    display: grid;
    grid-template-columns: min(24rem, 100%);
    align-content: start;
    justify-content: center;
    gap: 1rem;
    min-block-size: 100dvb;
    padding: clamp(2rem, 14dvb, 9rem) var(--gap) max(2rem, env(safe-area-inset-bottom));
  }

  p {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    font-weight: 500;
  }

  .card {
    gap: 1rem;
    padding: 1.5rem;
  }

  h1 {
    font-size: var(--size-name);
  }
</style>
