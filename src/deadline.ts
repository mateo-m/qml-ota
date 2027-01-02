import { Problem } from "./problem.js";

const LARGE_BYTES = 1024 * 1024;

type Request = {
  /** Who has to answer, for a person. */
  readonly host: string;
  /** How many bytes the request changes there. */
  readonly changes?: number;
};

/** Gives up when a host of files takes too long, because the changes that wait behind this one would wait too. */
export const withDeadline = async <Result>(
  { host, changes = 0 }: Request,
  work: (signal: AbortSignal) => Promise<Result>,
): Promise<Result> => {
  const minutes = changes > LARGE_BYTES ? 5 : 1;
  const controller = new AbortController();
  const late = Promise.withResolvers<never>();

  // The S3 client of Bun takes no signal for a question, so the end of the time has to end the wait too.
  const timer = setTimeout(() => {
    const time = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    const next =
      changes > 0 ? "The change can still be there, so look at the channel before you try again." : "Try again.";

    late.reject(new Problem(502, `${host} did not answer within ${time}. ${next}`));
    controller.abort();
  }, minutes * 60_000);

  try {
    return await Promise.race([work(controller.signal), late.promise]);
  } finally {
    // A timer that still runs would keep the answer in memory until the end of the time.
    clearTimeout(timer);
  }
};
