const SHOWN_MS = 2000;

/** Copies a text, and says so in the label of its button for a moment. */
export const createCopy = (getCopy: () => { readonly text: string; readonly label: string }) => {
  let state = $state<"ready" | "copied" | "blocked">("ready");
  let timer: ReturnType<typeof setTimeout> | undefined;

  return {
    get label() {
      switch (state) {
        case "ready":
          return getCopy().label;
        case "copied":
          return "Copied";
        case "blocked":
          return "Select the text and copy it";
      }
    },
    /** What a screen reader says after the click. */
    get message() {
      return state === "ready" ? "" : this.label;
    },
    onclick: async () => {
      clearTimeout(timer);
      try {
        // Without HTTPS the browser has no clipboard for the page.
        await navigator.clipboard.writeText(getCopy().text);
        state = "copied";
        // The button can copy again, so its name has to come back.
        timer = setTimeout(() => (state = "ready"), SHOWN_MS);
      } catch {
        state = "blocked";
      }
    },
  };
};
