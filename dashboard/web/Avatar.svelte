<script lang="ts">
  import { getPictureAddress } from "./picture.ts";

  type Props = {
    name: string;
    /** The id of the picture, or the address of one that is not saved yet. */
    picture: string | null;
    kind?: "person" | "organization";
    size?: "small" | "medium" | "large";
  };

  const { name, picture, kind = "person", size = "medium" }: Props = $props();

  let broken = $state<string | null>(null);

  const initials = $derived(
    name
      .replace(/@.*/, "")
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => [...part][0]?.toUpperCase())
      .join(""),
  );
</script>

<span class={["avatar", kind, size]} aria-hidden="true">
  {#if picture !== null && picture !== broken}
    <img
      src={picture.startsWith("data:") ? picture : getPictureAddress(picture)}
      alt=""
      draggable="false"
      onerror={() => (broken = picture)}
    />
  {:else}
    {initials}
  {/if}
</span>

<style>
  .avatar {
    --size: 1.75rem;

    position: relative;
    display: inline-grid;
    flex: none;
    place-items: center;
    inline-size: var(--size);
    block-size: var(--size);
    border-radius: 50%;
    font-size: calc(var(--size) * 0.43);
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0;
    color: var(--text-quiet);
    background: var(--fill-strong);
    overflow: clip;

    /* A white picture needs an edge on a white card. */
    &:has(img)::after {
      content: "";
      position: absolute;
      inset: 0;
      border: 1px solid var(--glass-edge);
      border-radius: inherit;
    }
  }

  .organization {
    border-radius: var(--radius-icon);

    &:has(img) {
      background: var(--surface);
    }
  }

  .small {
    --size: 1.5rem;
  }

  .large {
    --size: 6rem;
  }

  img {
    inline-size: 100%;
    block-size: 100%;
    object-fit: cover;
  }
</style>
