<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";

  import { iconQuery } from "./channel.ts";
  import { sessionQuery } from "./session.ts";

  type Props = {
    /** The name of the channel. */
    name: string;
    size?: "small" | "medium" | "large";
  };

  const { name, size = "small" }: Props = $props();

  const FIRST_HUE = 70;

  /** Steps of the golden angle keep the colors of neighbors far apart. */
  const STEP = 137.5;

  const session = createQuery(() => sessionQuery);

  const organizations = $derived(session.data?.status === "signed-in" ? session.data.organizations : []);
  const index = $derived(
    Math.max(0, ...organizations.map(({ channels }) => channels.findIndex((channel) => channel.name === name))),
  );

  const icon = createQuery(() => iconQuery(name));
</script>

<span
  class={["app", size, { missing: icon.data === null }]}
  style:--hue={(FIRST_HUE + index * STEP) % 360}
  aria-hidden="true"
>
  {#if icon.data}
    <img src={icon.data} alt="" draggable="false" />
  {:else if icon.data === null}
    {[...name][0]?.toUpperCase()}
  {/if}
</span>

<style>
  .app {
    --size: 1.25rem;

    position: relative;
    display: inline-grid;
    flex: none;
    place-items: center;
    inline-size: var(--size);
    block-size: var(--size);
    border-radius: var(--radius-icon);
    font-size: calc(var(--size) * 0.56);
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0;
    color: light-dark(oklch(42% 0.1 var(--hue)), oklch(88% 0.08 var(--hue)));
    background: var(--fill);
    overflow: clip;

    /* A white icon needs an edge on a white card. */
    &::after {
      content: "";
      position: absolute;
      inset: 0;
      border: 1px solid var(--glass-edge);
      border-radius: inherit;
    }
  }

  .missing {
    background: light-dark(oklch(92% 0.055 var(--hue)), oklch(34% 0.06 var(--hue)));
  }

  .medium {
    --size: 1.75rem;
  }

  .large {
    --size: 2.75rem;
  }

  img {
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
  }
</style>
