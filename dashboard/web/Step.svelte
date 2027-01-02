<script lang="ts">
  import { type Snippet, tick } from "svelte";

  import { stepIn, stepOut } from "./motion.ts";
  import { type Action, getSteps } from "./steps.svelte.ts";

  type Props = {
    title: string;
    /** Goes to the step before this one. */
    onback?: (() => unknown) | undefined;
    /** The button of a step without a form. */
    main?: Action | undefined;
    /** Stands above the main button. */
    other?: Action | undefined;
    children: Snippet;
  };

  const { title, onback, main, other, children }: Props = $props();

  const steps = getSteps();

  steps?.show({
    get title() {
      return title;
    },
    get onback() {
      return onback;
    },
    get main() {
      return main;
    },
    get other() {
      return other;
    },
  });

  // On a phone the keyboard would cover the step before the person reads it.
  const takeFocus = (node: HTMLElement) => {
    const field = matchMedia("(pointer: fine)").matches
      ? node.querySelector<HTMLElement>("input:not([type=file], [readonly], [aria-hidden])")
      : null;

    // The title of the tray has to change first, because it is the name of this step.
    void tick().then(() => (field ?? node).focus({ preventScroll: true }));
  };
</script>

<section
  tabindex="-1"
  aria-label={title}
  in:stepIn={steps?.side ?? 1}
  out:stepOut={steps?.side ?? 1}
  {@attach takeFocus}
>
  {@render children()}
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding: 0.5rem 1.25rem 1rem;

    &:focus-visible {
      outline: none;
    }

    /* Svelte makes the step that leaves inert. */
    &:global([inert]) {
      position: absolute;
      inset-inline: 0;
      inset-block-start: 0;
    }
  }
</style>
