import { cubicOut } from "svelte/easing";
import { prefersReducedMotion } from "svelte/motion";

import { spring } from "./spring.ts";

const fade = (shown: number, style: string) => `opacity: ${shown};${prefersReducedMotion.current ? "" : ` ${style}`}`;

/** A move that a person with reduced motion sees as a short fade. */
const move = (duration: number, getStyle: (left: number) => string) => (_node: Element) => ({
  duration,
  easing: spring,
  css: (shown: number, left: number) => fade(shown, getStyle(left)),
});

export const arrive = move(360, (left) => `scale: ${1 - 0.04 * left}`);
export const leave = move(180, (left) => `scale: ${1 - 0.04 * left}`);

/** One step of a tray takes the place of another, in the direction of the back button. */
export const stepIn = (node: Element, side: number) =>
  move(360, (left) => `translate: ${side * 2.5 * left}rem 0`)(node);
export const stepOut = (node: Element, side: number) =>
  move(240, (left) => `translate: ${side * -2.5 * left}rem 0`)(node);

/** The next page comes in, and a click on it counts at once. */
export const pageIn = (side: number, isDrawn: boolean) => ({
  duration: isDrawn ? 0 : 360,
  easing: spring,
  css: (shown: number, left: number) => fade(shown, `translate: ${side * 3.5 * left}rem 0`),
});

/** The last page goes on from where it is now, also when it was still coming in. */
export const pageOut = (node: HTMLElement) => {
  const { left, top, width } = node.getBoundingClientRect();
  const { opacity } = getComputedStyle(node);
  const bar = node.querySelector<HTMLElement>(".bar");

  for (const animation of node.getAnimations()) animation.cancel();

  // The title does not stick in a page that stands still, so it keeps its place as a distance from there.
  if (bar) {
    const from = bar.getBoundingClientRect().top;

    Object.assign(bar.style, { position: "relative", top: "0" });
    bar.style.top = `${from - bar.getBoundingClientRect().top}px`;
  }

  // It stays in place while the next page starts at its top.
  Object.assign(node.style, {
    position: "fixed",
    top: `${top}px`,
    left: `${left}px`,
    width: `${width}px`,
    pointerEvents: "none",
  });

  return (side: number, isDrawn: boolean) => ({
    duration: isDrawn ? 0 : 200,
    easing: spring,
    css: (shown: number, gone: number) => fade(Number(opacity) * shown, `translate: ${side * -3.5 * gone}rem 0`),
  });
};

export const getReflow = () => ({ duration: prefersReducedMotion.current ? 0 : 360, easing: spring });

/** One ring from the dot of a status. */
export const ping = (_node: Element) => ({
  duration: prefersReducedMotion.current ? 0 : 700,
  easing: cubicOut,
  css: (shown: number, left: number) => `opacity: ${0.5 * left}; scale: ${1 + 3 * shown}`,
});
