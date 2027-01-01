/** For when the focused element is gone, so the next key press goes on from the top of the page. */
export const focusTitle = () =>
  [...document.querySelectorAll<HTMLElement>("main h1")]
    // The page that leaves is inert.
    .find((title) => !title.closest("[inert]"))
    ?.focus({ preventScroll: true });
