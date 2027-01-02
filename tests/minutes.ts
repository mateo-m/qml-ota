import { spyOn } from "bun:test";

/** Makes the time limits of minutes shorter, and leaves every other timer as it is. */
export const shortenMinutes = (times: number) => {
  const start = globalThis.setTimeout;
  const startShorter = (run: () => void, ms = 0) => start(run, ms < 60_000 ? ms : ms / times);

  // The type of the spy also wants the parts that only Node has.
  return spyOn(globalThis, "setTimeout").mockImplementation(startShorter as never);
};
