<script lang="ts">
  import { Dialog } from "bits-ui";
  import { onMount, type Snippet } from "svelte";
  import { on } from "svelte/events";

  import { dragToClose } from "./drag.ts";
  import Icon from "./Icon.svelte";
  import Morph from "./Morph.svelte";
  import { arrive, leave, stepIn, stepOut } from "./motion.ts";
  import { createSteps } from "./steps.svelte.ts";
  import SubmitLabel from "./SubmitLabel.svelte";
  import { focusTitle } from "./title.ts";
  import { getTrigger } from "./trigger.ts";

  type Props = {
    /** Runs when the tray is gone, after its last frame. */
    onclose: () => void;
    /** The form only asks the server for something, so the person does not have to wait for the answer. */
    canLeave?: boolean;
    children: Snippet<[close: () => void]>;
  };

  const { onclose, canLeave = false, children }: Props = $props();

  const FIELD_SPACE = 8;

  /** With less room than this between the title and the buttons, the whole tray scrolls. */
  const STEP_SPACE = 96;

  /** The outline of a field is outside its box. */
  const OUTLINE = 2;

  const trigger = getTrigger();

  let isOpen = $state(false);

  /** What scrolls when the step is longer than the screen. */
  let scroller = $state<"none" | "step" | "tray">("none");

  let backdrop = $state.raw<HTMLElement | null>(null);

  const steps = createSteps();
  const { current } = $derived(steps);

  /** The person has to see the answer of the server, which can be an error. */
  const isBusy = $derived(!canLeave && (steps.submit?.isSending ?? false));

  const close = () => {
    isOpen = false;
  };

  /** What the person does to close the tray. */
  const dismiss = () => {
    if (!isBusy) close();
  };

  const main = $derived(
    steps.submit ??
      (current?.main && { ...current.main, id: undefined, tone: "primary", sending: "", isSending: false }),
  );

  // The button stays in its place for the next step, so the second click of a double click must not press that one.
  const press = (event: MouseEvent) => {
    if (event.detail > 1) event.preventDefault();
    else if (!steps.submit && current?.main) {
      // The next step can turn this button into the one that sends its form before the browser is done with this click,
      // and the same click would then send the form.
      event.preventDefault();
      current.main.onclick();
    }
  };

  // The tray moves in only when it opens after it is on the page.
  onMount(() => {
    isOpen = true;
  });

  /** It is still coming in, so the second click of a double click on the button of the page is not for the backdrop. */
  let isMoving = true;

  const pressBackdrop = ({ detail }: MouseEvent) => {
    if (detail <= 1 && !isMoving) dismiss();
  };

  const growFromTrigger = (node: HTMLElement) => {
    if (!trigger) return;

    const { x, y, width, height } = trigger.getBoundingClientRect();

    node.style.setProperty("--from-x", `${x + width / 2 - innerWidth / 2}px`);
    node.style.setProperty("--from-y", `${y + height / 2 - innerHeight / 2}px`);
  };

  // Chrome on Android sends its back gesture here.
  const closeOnBack = () => {
    if (!("CloseWatcher" in window)) return;

    let watcher: CloseWatcher;

    const watch = () => {
      watcher = new CloseWatcher();
      watcher.onclose = () => {
        if (isBusy) watch();
        else close();
      };
    };

    watch();

    return () => watcher.destroy();
  };

  // Safari on iOS puts its keyboard over the page and does not make the page smaller. It can also move the page up.
  const stayAboveKeyboard = (node: HTMLElement) => {
    const { visualViewport } = window;

    if (!visualViewport) return;

    const measure = () => {
      const { width, height, offsetTop } = visualViewport;
      // The page zoom of Safari changes `scale` too, but only two fingers make the visible area narrower than the page.
      const isPinched = width < document.documentElement.clientWidth - 1;
      const hidden = isPinched ? { above: 0, below: 0 } : { above: offsetTop, below: innerHeight - height - offsetTop };

      node.style.setProperty("--above", `${Math.max(0, hidden.above)}px`);
      node.style.setProperty("--below", `${Math.max(0, hidden.below)}px`);
    };

    visualViewport.addEventListener("resize", measure);
    visualViewport.addEventListener("scroll", measure);

    return () => {
      visualViewport.removeEventListener("resize", measure);
      visualViewport.removeEventListener("scroll", measure);
    };
  };

  // For a tap on a field, Safari on iOS scrolls the page under the tray, and the page stays there. It does not for a
  // focus from a script, and this event comes before its own.
  const keepPage = (node: HTMLElement) => {
    // Only Safari on iOS knows this property.
    if (!CSS.supports("-webkit-touch-callout", "none")) return;

    const stop = [
      on(node, "focusout", ({ relatedTarget }) => {
        if (!document.hasFocus()) return;
        if (relatedTarget instanceof HTMLInputElement) relatedTarget.focus({ preventScroll: true });
        // The next tap on the same field has to take the focus from something too.
        else if (relatedTarget === null) node.focus({ preventScroll: true });
      }),
      // A tap next to the tray closes the keyboard, but the field keeps the focus.
      on(node, "pointerdown", ({ target }) => {
        const isKeyboardOpen = visualViewport !== null && visualViewport.height < innerHeight;

        if (target === document.activeElement && !isKeyboardOpen) node.focus({ preventScroll: true });
      }),
    ];

    return () => stop.forEach((off) => off());
  };

  /** The keyboard makes the tray shorter, and the field has to stay in it. */
  const showField = (frame: HTMLElement) => {
    const { activeElement } = document;
    const box = scroller === "tray" ? frame : frame.querySelector(".body");

    if (!box || !(activeElement instanceof HTMLInputElement) || !box.contains(activeElement)) return;

    const { bottom } = (activeElement.closest(".field") ?? activeElement).getBoundingClientRect();
    const { top } = activeElement.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    const start = view.top + OUTLINE;
    // In a low tray the field itself comes before its hint.
    const distance = Math.min(bottom + FIELD_SPACE - view.bottom, top - start);

    if (distance > 0 || top < start) box.scrollTop += distance;
  };

  // CSS cannot move between the heights of two steps, so the frame copies the height of what it holds.
  const followHeight = (frame: HTMLElement) => {
    const parts = [...frame.querySelectorAll<HTMLElement>(":scope > .head, .content, :scope > .foot")];

    const measure = () => {
      const [header = 0, step = 0, footer = 0] = parts.map(({ offsetHeight }) => offsetHeight);
      const height = header + step + footer;
      const room = Number.parseFloat(getComputedStyle(frame).maxBlockSize);

      frame.style.blockSize = `${height}px`;
      if (height <= room + 1) scroller = "none";
      else scroller = room - header - footer < STEP_SPACE ? "tray" : "step";
      showField(frame);
    };
    const observer = new ResizeObserver(measure);

    measure();
    for (const part of [...parts, frame]) observer.observe(part);

    const stopFocus = on(frame, "focusin", () => showField(frame));

    return () => {
      observer.disconnect();
      stopFocus();
    };
  };

  const canDrag = (target: Element) =>
    !isBusy &&
    matchMedia("(width < 40rem)").matches &&
    !target.closest("input") &&
    (scroller === "none" || target.closest(".grip, .head") !== null);
</script>

<Dialog.Root
  bind:open={isOpen}
  onOpenChangeComplete={(open) => {
    isMoving = false;
    if (!open) onclose();
  }}
>
  <Dialog.Portal>
    <Dialog.Overlay bind:ref={backdrop} onclick={pressBackdrop}>
      {#snippet child({ props })}<div {...props} class="backdrop"></div>{/snippet}
    </Dialog.Overlay>
    <Dialog.Content
      onInteractOutside={(event) => event.preventDefault()}
      onEscapeKeydown={(event) => isBusy && event.preventDefault()}
      onOpenAutoFocus={(event) => event.preventDefault()}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        // The row of something that is deleted is inert while it leaves.
        if (trigger?.isConnected && !trigger.closest("[inert]")) trigger.focus({ preventScroll: true });
        else focusTitle();
      }}
    >
      {#snippet child({ props })}
        <div
          {...props}
          class="tray"
          data-scroller={scroller}
          {@attach growFromTrigger}
          {@attach closeOnBack}
          {@attach stayAboveKeyboard}
          {@attach keepPage}
          {@attach dragToClose({ canStart: canDrag, getBackdrop: () => backdrop, close })}
        >
          <div class="grip" aria-hidden="true"></div>
          <div class="frame" {@attach followHeight}>
            <div class="head">
              <button
                class={["round back", { shown: current?.onback }]}
                type="button"
                aria-label="Back"
                aria-disabled={isBusy}
                onclick={() => isBusy || current?.onback?.()}><Icon name="back" /></button
              >
              <Dialog.Title level={2}>
                {#snippet child({ props })}
                  <h2 {...props}>
                    {#key current?.title}
                      <span in:stepIn={steps.side} out:stepOut={steps.side}>{current?.title}</span>
                    {/key}
                  </h2>
                {/snippet}
              </Dialog.Title>
            </div>
            <div class="body">
              <div class="content">{@render children(close)}</div>
            </div>
            <div class="foot">
              {#if current?.other}
                <button
                  class="button other"
                  type="button"
                  aria-disabled={isBusy}
                  onclick={({ detail }) => detail > 1 || isBusy || current?.other?.onclick()}
                  in:arrive
                  out:leave><Morph text={current.other.label} /></button
                >
              {/if}
              {#if main}
                <button
                  class="button main {main.tone}"
                  type={main.id ? "submit" : "button"}
                  form={main.id}
                  aria-disabled={main.isSending}
                  onclick={press}
                  ><SubmitLabel text={main.label} sending={main.sending} isSending={main.isSending} /></button
                >
              {/if}
            </div>
          </div>
          <button class="round close" type="button" aria-label="Close" aria-disabled={isBusy} onclick={dismiss}
            ><Icon name="close" /></button
          >
        </div>
      {/snippet}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  /* The backdrop cannot cover the place of the scrollbar, which shows the color of the page behind the body. Only a mix
     in sRGB gives the color that the page has under the backdrop. */
  :global(:root:has(> body > .backdrop:not([data-ending-style]))) {
    background: var(--page-behind);
  }

  /* It is as tall as the page, because Safari on iOS cuts a fixed box off at its bar and shows the page under it. */
  .backdrop {
    position: absolute;
    z-index: var(--layer-backdrop);
    inset: 0;
    background: var(--backdrop);
    transition: opacity 240ms var(--ease-out);

    &:is([data-starting-style], [data-ending-style]) {
      opacity: 0;
    }
  }

  .tray {
    --above: 0px;
    --below: 0px;
    --edge: max(0.5rem, env(safe-area-inset-bottom), var(--below) + 0.5rem);

    position: fixed;
    z-index: var(--layer-tray);
    inset-inline: 0.5rem;
    inset-block-end: var(--edge);
    max-inline-size: 27rem;
    margin-inline: auto;
    border: 1px solid transparent;
    border-radius: var(--radius-tray);
    background: var(--raised) padding-box;
    box-shadow: var(--shadow);
    outline: none;
    overflow: clip;
    touch-action: pinch-zoom;

    &:not([data-scroller="none"]) {
      touch-action: auto;
    }

    &[data-dragged] {
      user-select: none;
    }

    &:is([data-starting-style], [data-ending-style]) {
      opacity: 0;
    }
  }

  /* The title and the buttons keep their places at the two ends, and only the step between them changes. */
  .frame {
    display: flex;
    flex-direction: column;
    max-block-size: calc(100dvb - 1rem - var(--edge) - max(var(--above), env(safe-area-inset-top)));
    overflow: clip;

    [data-scroller="tray"] > & {
      overflow: hidden auto;
      overscroll-behavior: contain;
    }
  }

  .head {
    position: relative;
    z-index: 1;
    flex: none;
    padding: 1.25rem 3.5rem 0.5rem 1.25rem;
    background:
      radial-gradient(70% 100% at 50% 0 in oklab, var(--wash), var(--wash-end) 55%, transparent), var(--raised);
    touch-action: none;
  }

  h2 {
    display: grid;
    /* The room for the back button. The title keeps its lines when the button comes. */
    margin-inline-end: 2rem;
    font-size: var(--size-heading);
    overflow-wrap: anywhere;

    span {
      grid-area: 1 / 1;
    }
  }

  .body {
    flex: 1 1 auto;
    min-block-size: 0;
    overflow: clip;

    [data-scroller="step"] & {
      overflow: hidden auto;
      overscroll-behavior: contain;
    }

    [data-scroller="tray"] & {
      flex: none;
    }
  }

  /* The steps hold on to this box while one takes the place of the other. */
  .content {
    position: relative;
  }

  .foot {
    position: relative;
    z-index: 1;
    display: grid;
    flex: none;
    gap: 0.5rem;
    padding: 0 1.25rem 1.25rem;
    background: var(--raised);
  }

  /* The step goes away under both ends. */
  .head::after,
  .foot::before {
    content: "";
    position: absolute;
    inset-inline: 0;
    block-size: 0.5rem;
    background: linear-gradient(to bottom in oklab, var(--raised), transparent);
    pointer-events: none;
  }

  .head::after {
    inset-block-start: 100%;
  }

  .foot::before {
    inset-block-end: 100%;
    background: linear-gradient(to top in oklab, var(--raised), transparent);
  }

  .foot .button {
    --height: calc(var(--control) + 0.25rem);
  }

  .main {
    grid-row: 2;
  }

  /* While it leaves, the button under it stays at the bottom. */
  .other:global([inert]) {
    position: absolute;
    inset-inline: 1.25rem;
    inset-block-end: calc(var(--control) + 2rem);
  }

  .grip {
    position: absolute;
    z-index: 2;
    inset-block-start: 0;
    inset-inline: 0;
    block-size: 1.25rem;
    touch-action: none;

    &::before {
      content: "";
      position: absolute;
      inset-block-start: 0.5rem;
      inset-inline: calc(50% - 1.125rem);
      block-size: 0.25rem;
      border-radius: var(--radius-full);
      background: var(--fill-strong);
    }
  }

  .round {
    position: absolute;
    z-index: 2;
    inset-block-start: 0.875rem;
    display: grid;
    place-items: center;
    inline-size: 2rem;
    block-size: 2rem;
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    color: var(--text-quiet);
    background: none;
    cursor: pointer;

    &::after {
      content: "";
      position: absolute;
      inset: -0.375rem;
    }

    @media (hover: hover) and (pointer: fine) {
      &:hover {
        color: var(--text);
        background: var(--fill);
      }
    }

    &:active {
      background: var(--fill-strong);
    }

    &[aria-disabled="true"] {
      cursor: progress;
    }
  }

  .close {
    inset-inline-end: 0.875rem;
  }

  .back {
    inset-inline-start: 0.75rem;

    &:not(.shown) {
      visibility: hidden;
      opacity: 0;
    }
  }

  .back.shown ~ h2 {
    translate: 2rem 0;

    &:dir(rtl) {
      translate: -2rem 0;
    }
  }

  @media (width >= 40rem) {
    .tray {
      inset-block: 0;
      block-size: fit-content;
      margin: auto;
      transform-origin: calc(50% + var(--from-x, 0px)) calc(50% + var(--from-y, 0px));
      touch-action: auto;
    }

    .frame {
      max-block-size: calc(100dvb - 4rem);
    }

    .grip {
      display: none;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tray,
    .back {
      transition:
        opacity 160ms ease,
        visibility 160ms;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .round {
      transition: scale 140ms var(--ease-out);

      &:active {
        scale: 0.96;
      }
    }

    .back {
      transition:
        opacity 200ms var(--ease-out),
        visibility 200ms,
        translate 360ms var(--spring),
        scale 140ms var(--ease-out);

      &:not(.shown) {
        translate: 1rem 0;

        &:dir(rtl) {
          translate: -1rem 0;
        }
      }
    }

    h2 {
      transition: translate 360ms var(--spring);
    }

    .frame {
      transition: block-size 360ms var(--spring);
    }

    @media (width < 40rem) {
      /* Both edges move together when the keyboard comes and goes. */
      .frame {
        transition:
          block-size 360ms var(--spring),
          max-block-size 360ms var(--spring);
      }

      .tray {
        transition:
          translate 450ms var(--spring),
          inset-block-end 360ms var(--spring);

        &:is([data-starting-style], [data-ending-style]) {
          opacity: 1;
          translate: 0 calc(100% + var(--edge) + 1rem);
        }

        &[data-ending-style] {
          transition-duration: 300ms;
        }

        /* The spring of the finger takes it out. */
        &[data-dragged][data-ending-style] {
          translate: none;
        }
      }
    }

    @media (width >= 40rem) {
      .tray {
        transition:
          opacity 200ms var(--ease-out),
          scale 360ms var(--spring);

        &:is([data-starting-style], [data-ending-style]) {
          scale: 0.97;
        }

        &[data-ending-style] {
          transition-duration: 150ms;
        }
      }
    }
  }
</style>
