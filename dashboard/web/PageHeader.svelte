<script lang="ts">
  import type { Snippet } from "svelte";

  import AppIcon from "./AppIcon.svelte";
  import { bars } from "./bars.svelte.ts";
  import Breadcrumbs from "./Breadcrumbs.svelte";

  type Props = {
    title: string;
    /** The pages above this one, from the top. */
    parents?: readonly { readonly name: string; readonly href: string }[];
    /** The title is the name of a channel. */
    isChannel?: boolean;
    /** The buttons of the page. */
    children?: Snippet;
  };

  const { title, parents = [], isChannel = false, children }: Props = $props();
</script>

<div class={["bar", { small: bars.isSmall, alone: bars.isAlone, tabs: bars.hasTabs }]}>
  <div class="glass"></div>
  {#if parents.length > 0}<Breadcrumbs {parents} />{/if}
  <div class="title">
    {#if isChannel}<AppIcon name={title} size="large" />{/if}
    <h1 tabindex="-1" translate={isChannel ? "no" : undefined}>{title}</h1>
  </div>
  {#if children}<div class="buttons">{@render children()}</div>{/if}
</div>

<style>
  /* Its box always has the same height, so the page under it does not move when the title gets small. */
  .bar {
    position: sticky;
    z-index: var(--layer-header);
    inset-block-start: var(--bar-top);
    display: flex;
    align-items: center;
    block-size: 3rem;
    margin-block-end: 0.75rem;

    /* What goes under the bar fades out at the edge of the page, so no cut line stands above the glass. */
    &::before {
      content: "";
      position: absolute;
      inset: calc(-0.25rem - var(--bar-top)) -1rem 50%;
      background: linear-gradient(in oklab, var(--page) 30%, transparent);
      opacity: 0;
      transition: opacity 200ms ease;
      pointer-events: none;
    }

    &.small::before {
      opacity: 1;
    }
  }

  /* It comes when the page goes under it. */
  .glass {
    position: absolute;
    inset: -0.25rem -0.5rem;
    border: 1px solid var(--glass-edge);
    border-radius: var(--radius-card);
    background: var(--glass) padding-box;
    backdrop-filter: var(--frost);
    box-shadow: var(--shadow-near);
    opacity: 0;
    transition: opacity 200ms ease;

    .small > & {
      opacity: 1;
    }
  }

  /* Above the glass. */
  .bar > :global(:not(.glass)) {
    position: relative;
  }

  /* It is always on the screen, so the page does not move when the focus comes to it. */
  .bar,
  .bar :global(*) {
    scroll-margin-block-start: 0;
  }

  .title {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.75rem;
    min-inline-size: 0;
    transform-origin: 0 50%;

    &:dir(rtl) {
      transform-origin: 100% 50%;
    }

    .small > & {
      scale: 0.72;
    }
  }

  /* The name needs the room, and the tab above has the icon too. */
  @media (width < 22.5rem) {
    .title > :global(:not(h1)) {
      display: none;
    }
  }

  h1 {
    overflow: clip;
    overflow-clip-margin: 0.25rem;
    text-overflow: ellipsis;
    white-space: nowrap;

    &:focus-visible {
      outline-color: transparent;
    }
  }

  .buttons {
    display: flex;
    flex: none;
    gap: 0.5rem;
    padding-inline-start: 0.75rem;
  }

  /* On a narrow page the tabs stand on the same glass, so there is only one card at the top. */
  @media (width < 56rem) {
    .tabs > .glass {
      inset-block-start: -2.875rem;
    }
  }

  @media (width >= 56rem) {
    .glass {
      inset-inline: -0.75rem;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .glass {
      scale: 0.985;
      transition:
        opacity 200ms ease,
        scale 360ms var(--spring);
    }

    .small > .glass {
      scale: 1;
    }

    .title {
      transition: scale 360ms var(--spring);
    }

    /* Without the tabs, the title goes up to their place, and the glass gets as high as the title. A scale would change
       its round corners. */
    @media (width < 56rem) {
      .bar {
        transition: translate 360ms var(--spring);

        &.alone {
          translate: 0 -2.625rem;
        }
      }

      .glass {
        scale: 1;
        transition:
          opacity 200ms ease,
          inset-block-start 360ms var(--spring);

        .alone.tabs > & {
          inset-block-start: -0.25rem;
        }
      }
    }
  }
</style>
