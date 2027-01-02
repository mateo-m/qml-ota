import type { Attachment } from "svelte/attachments";
import { on } from "svelte/events";
import { prefersReducedMotion } from "svelte/motion";

import { getLeft } from "./spring.ts";

/** A finger that moves less than this presses a button. */
const SLACK = 8;

/** The speed comes from the last moves only, in milliseconds. */
const RECENT = 100;

const FRAME = 1000 / 60;

/** How far a scroll would still go at this speed, in pixels per second. */
const project = (speed: number) => ((speed / 1000) * 0.998) / (1 - 0.998);

/** Past the edge the tray follows less and less. */
const resist = (distance: number, size: number) => (distance * size * 0.55) / (size + 0.55 * distance);

/** The places of a spring, one for each frame. It starts at the speed of the finger. */
const getSpring = (from: number, to: number, speed: number) => {
  const places = [from];

  while (places.length < 60) {
    const place = to + getLeft(from - to, speed, (places.length * FRAME) / 1000, 0.3);

    if (Math.abs(place - to) < 0.25 && Math.abs(place - (places.at(-1) ?? from)) < 0.25) break;
    places.push(place);
  }

  return [...places, to];
};

/** How far the tray is from its own place on the screen, also while it still comes in. */
const getPlace = (node: HTMLElement) => {
  const y = node.getBoundingClientRect().top - node.offsetTop;

  // `offsetTop` is a whole number.
  return Math.abs(y) < 1 ? 0 : y;
};

type Options = {
  /** Where a drag can start. */
  readonly canStart: (target: Element) => boolean;
  readonly getBackdrop: () => HTMLElement | null;
  readonly close: () => void;
};

/** Lets a finger pull a tray down. The tray follows the finger, keeps its speed, and can be caught while it moves. */
export const dragToClose =
  ({ canStart, getBackdrop, close }: Options): Attachment<HTMLElement> =>
  (node) => {
    let finger: { id: number; x: number; y: number; start: number; isDragging: boolean } | null = null;
    let moves: { at: number; y: number }[] = [];
    let isClosing = false;

    const place = (y: number) => {
      const backdrop = getBackdrop();

      node.style.transform = `translateY(${y}px)`;
      if (backdrop) backdrop.style.opacity = String(1 - Math.max(0, y) / node.offsetHeight);
    };

    const release = () => {
      node.style.transform = "";
      getBackdrop()?.style.removeProperty("opacity");
      delete node.dataset.dragged;
    };

    const spring = (to: number, speed: number) => {
      const places = getSpring(getPlace(node), to, speed);

      return node.animate(
        places.map((y) => ({ transform: `translateY(${y}px)` })),
        { duration: (places.length - 1) * FRAME, fill: "forwards" },
      );
    };

    const settle = (speed: number) => {
      if (prefersReducedMotion.current) return release();

      const animation = spring(0, speed);

      getBackdrop()?.style.removeProperty("opacity");
      animation.onfinish = () => {
        animation.cancel();
        release();
      };
    };

    const press = (event: PointerEvent) => {
      if (isClosing || finger || !event.isPrimary || event.button !== 0) return;
      if (!(event.target instanceof Element) || !canStart(event.target)) return;

      const start = getPlace(node);

      for (const animation of node.getAnimations()) {
        if (!(animation instanceof CSSTransition)) animation.cancel();
      }
      if (start !== 0) place(start);
      finger = { id: event.pointerId, x: event.clientX, y: event.clientY, start, isDragging: false };
      moves = [];
    };

    const drag = (event: PointerEvent) => {
      if (event.pointerId !== finger?.id) return;

      const distance = event.clientY - finger.y;

      if (!finger.isDragging) {
        if (Math.hypot(event.clientX - finger.x, distance) < SLACK) return;
        if (Math.abs(event.clientX - finger.x) > Math.abs(distance)) {
          finger = null;
          if (getPlace(node) !== 0) settle(0);
          return;
        }
        finger.isDragging = true;
        finger.y = event.clientY;
        finger.start = getPlace(node);
        for (const animation of node.getAnimations()) animation.finish();
        node.dataset.dragged = "";
        node.setPointerCapture(event.pointerId);
      }

      const y = finger.start + event.clientY - finger.y;

      place(y < 0 ? -resist(-y, node.offsetHeight) : y);
      moves = [...moves.filter(({ at }) => event.timeStamp - at < RECENT), { at: event.timeStamp, y: event.clientY }];
    };

    const lift = (event: PointerEvent) => {
      if (event.pointerId !== finger?.id) return;

      const [first] = moves;
      const last = moves.at(-1);
      const isStill = !first || !last || first === last || event.timeStamp - last.at > RECENT;
      const speed = isStill ? 0 : ((last.y - first.y) / (last.at - first.at)) * 1000;
      const y = getPlace(node);
      const { isDragging } = finger;
      const backdrop = getBackdrop();

      finger = null;
      if (!isDragging && y === 0) return;
      if (event.type !== "pointerup" || speed < 0 || y + project(speed) < node.offsetHeight / 2) return settle(speed);

      isClosing = true;
      // The value of the finger would win over the one in the styles, and the page would light up in one frame.
      if (backdrop) backdrop.style.opacity = "0";
      // The tray waits for this animation before it goes away.
      if (!prefersReducedMotion.current) spring(innerHeight - node.offsetTop, speed);
      close();
    };

    const stop = [
      on(node, "pointerdown", press),
      on(node, "pointermove", drag),
      on(node, "pointerup", lift),
      on(node, "pointercancel", lift),
    ];

    return () => stop.forEach((off) => off());
  };
