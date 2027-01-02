<script lang="ts">
  import { Collapsible } from "bits-ui";
  import type { Snippet } from "svelte";

  import Icon from "./Icon.svelte";

  type Props = {
    title: string;
    /** What a person learns without opening it. */
    note: string;
    children: Snippet;
  };

  const { title, note, children }: Props = $props();
</script>

<Collapsible.Root>
  {#snippet child({ props })}
    <section {...props} class="card">
      <h2>
        <Collapsible.Trigger>
          {#snippet child({ props })}
            <button {...props}>
              {title}
              <span class="note quiet">{note}</span>
              <span class="sign quiet"><Icon name="open" /></span>
            </button>
          {/snippet}
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Content hiddenUntilFound>
        {#snippet child({ props })}
          <div {...props} class="room">
            <div class="clip"><div class="content">{@render children()}</div></div>
          </div>
        {/snippet}
      </Collapsible.Content>
    </section>
  {/snippet}
</Collapsible.Root>

<style>
  .card {
    display: block;
    padding: 0;
    overflow: clip;
  }

  button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    inline-size: 100%;
    min-block-size: 3.25rem;
    padding: 0 1.25rem;
    border: 0;
    border-radius: var(--radius-card);
    text-align: start;
    background: none;
    cursor: pointer;
    user-select: none;

    &:focus-visible {
      outline-offset: -3px;
    }

    &:active {
      background: var(--fill);
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover .sign {
        color: var(--text);
      }
    }
  }

  .note {
    flex: 1;
    font-size: var(--size-body);
    font-weight: 400;
    text-align: end;
    font-variant-numeric: tabular-nums;

    &::first-letter {
      text-transform: uppercase;
    }
  }

  .sign {
    transition: color 140ms ease;
  }

  [data-state="open"] > .sign {
    rotate: x 180deg;
  }

  /* A row of a grid moves to the height of its content without a script that measures it, and it can turn round. */
  .room:not([hidden]) {
    display: grid;
    grid-template-rows: 1fr;

    &:is([data-starting-style], [data-ending-style]) {
      grid-template-rows: 0fr;
    }
  }

  .clip {
    min-block-size: 0;
    min-inline-size: 0;
    overflow: clip;
  }

  .content {
    container-type: inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
    padding: 0.5rem 1.25rem 1.25rem;
    transition: opacity 200ms ease;

    [data-starting-style] & {
      opacity: 0;
    }

    [data-ending-style] & {
      opacity: 0;
      transition-duration: 140ms;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .sign {
      transition:
        color 140ms ease,
        rotate 360ms var(--spring);
    }

    /* Bits UI measures the content when it starts to close, and switches the transition off for that with an inline style. */
    .room {
      transition: grid-template-rows 360ms var(--spring) !important;
    }
  }
</style>
