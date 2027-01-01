import { THEMES, type Theme } from "../shared/themes.ts";

type Choice = Theme | "system";

const YEAR = 365 * 24 * 60 * 60;

/** `--page` in both themes, for the bars of a browser around the page. */
const PAGES: Record<Theme, string> = { light: "#f6f7f4", dark: "#0c0c0a" };

let choice = $state<Choice>(THEMES.find((theme) => document.cookie.split("; ").includes(`theme=${theme}`)) ?? "system");

const show = () => {
  const { documentElement } = document;

  documentElement.dataset.still = "";
  if (choice === "system") delete documentElement.dataset.theme;
  else documentElement.dataset.theme = choice;

  for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")) {
    meta.content = PAGES[choice === "system" ? (meta.media.includes("dark") ? "dark" : "light") : choice];
  }

  // Reading a style makes the browser apply the colors now, before the transitions come back.
  void getComputedStyle(documentElement).color;
  delete documentElement.dataset.still;
};

show();

export const theme = {
  get choice() {
    return choice;
  },
};

// The server reads the cookie, so the next page starts in the right colors.
export const chooseTheme = (next: Choice) => {
  choice = next;
  document.cookie = `theme=${next}; path=/; samesite=strict; max-age=${next === "system" ? 0 : YEAR}`;
  // A browser without this API changes the colors at once.
  if ("startViewTransition" in document) document.startViewTransition(show);
  else show();
};
