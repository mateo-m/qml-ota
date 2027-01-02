import { Problem } from "./problem.js";

const LARGE_BYTES = 1024 * 1024;

type Request = {
  /** Who has to answer, for a person. */
  readonly host: string;
  /** How many bytes the request changes there. */
  readonly changes?: number;
};

/** Gives up when a host of files takes too long, because the changes that wait behind this one would wait too. */
export const withDeadline = <Result>(
  { host, changes = 0 }: Request,
  work: (signal: AbortSignal) => Promise<Result>,
): Promise<Result> => {
  const minutes = changes > LARGE_BYTES ? 5 : 1;
  const signal = AbortSignal.timeout(minutes * 60_000);
  const late = Promise.withResolvers<never>();

  // The S3 client of Bun takes no signal for a question, so the end of the signal has to end the wait too.
  signal.addEventListener("abort", () => {
    const time = minutes === 1 ? "1 minute" : `${minutes} minutes`;
    const next =
      changes > 0 ? "The change can still be there, so look at the channel before you try again." : "Try again.";

    late.reject(new Problem(502, `${host} did not answer within ${time}. ${next}`));
  });

  // Work that throws before it gives a promise must not leave the end of the time without a handler.
  const answer = (async () => work(signal))();

  return Promise.race([answer, late.promise]);
};
