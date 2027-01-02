/** A spring comes to rest later than it looks: after this many times its duration, less than 0.1% is left. */
const REST = 1.5;

/** How much of a distance is left. The spring has no bounce, and one that somebody throws starts at that speed. */
export const getLeft = (distance: number, speed: number, seconds: number, duration: number) => {
  const pull = (2 * Math.PI) / duration;

  return (distance + (speed + pull * distance) * seconds) * Math.exp(-pull * seconds);
};

/** The same spring for an animation with a fixed time. `--spring` in `app.css` has its points. */
export const spring = (progress: number) => (progress === 1 ? 1 : 1 - getLeft(1, 0, progress * REST, 1));
