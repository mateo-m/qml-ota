<script lang="ts">
  import Icon from "./Icon.svelte";

  type Props = {
    /** The pages above this one, from the top. The title of this page stands after them. */
    parents: readonly { readonly name: string; readonly href: string }[];
  };

  const { parents }: Props = $props();
</script>

<nav aria-label="Breadcrumbs">
  <ol>
    {#each parents as { name, href } (href)}
      <li>
        <a {href}><span class="back"><Icon name="back" /></span><span class="name">{name}</span></a>
      </li>
    {/each}
  </ol>
</nav>

<style>
  ol {
    display: flex;
    align-items: center;
  }

  li {
    display: flex;
    align-items: center;

    &::after {
      content: "/" / "";
      padding-inline: 0.25rem 0.625rem;
      color: var(--text-quiet);
    }
  }

  a {
    display: flex;
    align-items: center;
    min-block-size: var(--control);
    margin-inline-start: -0.5rem;
    padding-inline: 0.5rem;
    border-radius: var(--radius);
    font-weight: 500;
    text-decoration: none;
    white-space: nowrap;
    color: var(--text-quiet);
    transition: color 140ms ease;

    &:active {
      color: var(--text);
      background: var(--fill-strong);
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover {
        color: var(--text);
        background: var(--fill);
      }
    }
  }

  .back {
    display: none;
  }

  /* A narrow page has room for the way back only. */
  @media (width < 36rem) {
    li:not(:last-child) {
      display: none;
    }

    li::after {
      content: none;
    }

    a {
      justify-content: center;
      inline-size: 2.25rem;
      margin-inline-end: 0.25rem;
      padding: 0;
    }

    .back {
      display: grid;
    }

    .name {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      clip-path: inset(50%);
      overflow: clip;
    }
  }
</style>
