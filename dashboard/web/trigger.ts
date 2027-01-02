let pressed: HTMLElement | null = null;

const remember = ({ target }: Event) => {
  const button = target instanceof Element ? target.closest<HTMLElement>("main button") : null;

  if (button) pressed = button;
};

// Safari gives no focus to a button that is clicked, so the focus does not say which one opened a tray.
document.addEventListener("pointerdown", remember, true);
document.addEventListener("click", remember, true);

/** The last pressed button of the page below the trays. */
export const getTrigger = () => (pressed?.isConnected ? pressed : null);
