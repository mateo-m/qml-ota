import { tick } from "svelte";

import { focusTitle } from "./title.ts";

const PAGES = [
  "people",
  "roles",
  "log",
  "settings",
  "users",
  "organizations",
  "server-log",
  "account",
  "security",
] as const;

type Page = (typeof PAGES)[number];

let search = $state.raw(location.search);

const values = $derived(new URLSearchParams(search));

/** The browser already moved this page in, for example under a finger that swipes back. */
let isDrawn = false;

let isLeaving = false;

/**
 * When the new page is short and the bottom bar of Safari on an iPhone is closed, Safari moves the page down again after
 * `scrollTo`. It does not while the page stays as high as the last one.
 */
const holdHeight = () => {
  const root = document.documentElement;

  if (!("onscrollend" in window)) return false;
  root.style.minBlockSize = `${root.scrollHeight}px`;

  return true;
};

const releaseHeight = () => document.documentElement.style.removeProperty("min-block-size");

// A browser without this API loads the page again, and then the address says the same.
if ("navigation" in window) {
  navigation.addEventListener("navigate", (event) => {
    const next = new URL(event.destination.url);

    if (isLeaving || !event.canIntercept || event.hashChange || event.downloadRequest !== null) return;
    if (event.navigationType === "reload" || next.pathname !== location.pathname) return;

    navigation.updateCurrentEntry({ state: scrollY });

    event.intercept({
      // Safari on an iPhone goes to a wrong place on its own.
      scroll: "manual",
      // The focus stays on a tab, so the next key press goes on from there.
      focusReset: "manual",
      handler: async () => {
        const before = scrollY;
        const isHeld = holdHeight();

        isDrawn = event.hasUAVisualTransition;
        search = next.search;
        await tick();
        // Safari does not have this state in `event.destination`.
        scrollTo(0, Number(navigation.currentEntry?.getState() ?? 0));
        if (scrollY === before) releaseHeight();
        else if (isHeld) addEventListener("scrollend", releaseHeight, { once: true });
        if (document.activeElement === document.body || document.activeElement?.closest("[inert]")) focusTitle();
      },
    });
  });
}

/** What the address says. Each value is `null` while the address does not have it. */
export const place = {
  get isDrawn() {
    return isDrawn;
  },
  get organization() {
    return values.get("organization");
  },
  get channel() {
    return values.get("channel");
  },
  /** A page that is not about one channel. Without it the page shows the channel, or all of them. */
  get page() {
    return PAGES.find((page) => page === values.get("page"));
  },
  get invitation() {
    return values.get("invitation");
  },
  get setup() {
    return values.get("setup");
  },
  get reset() {
    return values.get("reset");
  },
  /** How the sign-in at the provider of an organization ended. */
  get sso() {
    return values.get("sso");
  },
  /** An agent on another computer gave the person a link to this page. */
  get code() {
    return location.pathname === "/connect" ? values.get("user_code") : null;
  },
  /** An app sent the person here to get access. */
  get request() {
    if (location.pathname !== "/connect") return null;

    return {
      clientId: values.has("error") ? null : values.get("client_id"),
      target: values.get("redirect_uri") ?? "",
      scopes: values.get("scope")?.split(" ") ?? [],
    };
  },
};

/** Loads the page from the start, so nothing that one person saw stays for the next one. */
export const loadPlace = (address: string) => {
  isLeaving = true;
  location.replace(address);
};

export const getPlace = (organization: string, view: { channel: string } | { page: Page } | object = {}) =>
  `/?${new URLSearchParams({ organization, ...view })}`;
