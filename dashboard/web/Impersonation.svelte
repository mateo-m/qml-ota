<script lang="ts">
  import { createMutation } from "@tanstack/svelte-query";

  import Problem from "./Problem.svelte";
  import SubmitLabel from "./SubmitLabel.svelte";
  import { stopImpersonationMutation } from "./users.ts";

  type Props = {
    /** The person whose account it is. */
    name: string;
  };

  const { name }: Props = $props();

  const stop = createMutation(() => stopImpersonationMutation);

  const isSending = $derived(stop.status === "pending" || stop.status === "success");
</script>

<section aria-label="Another account">
  {#if stop.status === "error"}<Problem error={stop.error} />{/if}
  <div>
    <p>You are signed in as <strong>{name}</strong></p>
    <button
      class="button primary"
      aria-disabled={isSending}
      onclick={({ detail }) => detail > 1 || isSending || stop.mutate()}
    >
      <SubmitLabel text="Go back" sending="Going back" {isSending} />
    </button>
  </div>
</section>

<style>
  section {
    position: sticky;
    z-index: var(--layer-bar);
    inset-block-end: max(0.75rem, env(safe-area-inset-bottom));
    display: grid;
    gap: 0.5rem;
    inline-size: fit-content;
    max-inline-size: min(36rem, 100% - 1rem);
    margin: 0 auto max(0.75rem, env(safe-area-inset-bottom));
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    border: 1px solid var(--warning-line);
    border-radius: var(--radius-card);
    color: var(--warning);
    background: var(--warning-fill);
    box-shadow: var(--shadow-near);
  }

  div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }

  p {
    overflow-wrap: anywhere;
  }

  strong {
    font-weight: 600;
  }

  .button {
    flex: none;
  }
</style>
