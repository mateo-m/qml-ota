import { MediaQuery } from "svelte/reactivity";
import { scrollY } from "svelte/reactivity/window";

/** How far a person scrolls down before the tabs go away, and up before they come back. */
const AWAY_PX = 40;
const BACK_PX = 8;

const wide = new MediaQuery("width >= 56rem");

let hasTabs = $state(true);

/** Where the page gets to the title. On a narrow page the row with the organization scrolls away first. */
const smallFrom = $derived(
  (wide.current || !hasTabs ? 0.75 : 4.625) * Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
);

const isSmall = $derived((scrollY.current ?? 0) > smallFrom);

let isDown = $state(false);

let hasFocus = $state(false);

/** The highest point since the tabs came back, or the lowest one since they went away. */
let edge = 0;

/** What the bars at the top do while the page under them scrolls. */
export const bars = {
  /** The title is small, and stands on glass. */
  get isSmall() {
    return isSmall;
  },
  /** The tabs of a narrow page are away, and the title has the top for itself. */
  get isAlone() {
    return hasTabs && isSmall && isDown && !hasFocus;
  },
  get hasTabs() {
    return hasTabs;
  },
  /** For a page that stands on its own, while it is there. */
  leaveOutTabs: () => {
    hasTabs = false;

    return () => {
      hasTabs = true;
    };
  },
  /** A person who uses the keyboard has to see the tab that they are on. A tap also gives focus, and there the tabs go. */
  holdFocus: ({ target }: FocusEvent) => {
    hasFocus = target instanceof Element && target.matches(":focus-visible");
  },
  releaseFocus: () => {
    hasFocus = false;
  },
  follow: () => {
    // Safari scrolls past the end and back, and the way back is not a person who scrolls up.
    const now = Math.min(window.scrollY, document.documentElement.scrollHeight - innerHeight);

    edge = isDown ? Math.max(edge, now) : Math.min(edge, now);
    if (isDown ? edge - now <= BACK_PX : now - edge <= AWAY_PX) return;

    isDown = !isDown;
    edge = now;
  },
};
