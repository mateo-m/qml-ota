import { treaty } from "@elysia/eden";

import type { App } from "../server/app.ts";

// Otherwise the client turns a text such as "2026-01-31" into a Date.
export const { api } = treaty<App>(location.origin, { parseDate: false });

/** An error that the page can show as it is. */
export class Failure extends Error {
  constructor(
    message: string,
    /** The status of the answer. Without an answer there is none. */
    readonly status?: number,
    readonly details: readonly string[] = [],
  ) {
    super(message);
  }
}

export const NO_ANSWER = "The dashboard does not answer. Check your connection and try again.";

// From a proxy with a lower limit than the dashboard.
const TOO_LARGE = "The folder is too large for this server. Take out the files that the app does not need.";

type Answer<Data> =
  | { readonly data: Data; readonly error: null }
  | { readonly data: null; readonly error: { readonly status: unknown; readonly value: unknown } };

const isProblem = (value: unknown): value is { message: string; details: string[] } =>
  typeof value === "object" && value !== null && "message" in value && "details" in value;

export const readAnswer = async <Data>(request: Promise<Answer<Data>>) => {
  const { data, error } = await request.catch(() => {
    throw new Failure(NO_ANSWER);
  });

  if (error === null) return data;
  // Without an answer the client reports a status of its own, 503, with the error of the browser.
  if (typeof error.status !== "number" || error.value instanceof Error) throw new Failure(NO_ANSWER);
  if (isProblem(error.value)) throw new Failure(error.value.message, error.status, error.value.details);

  if (error.status === 413) throw new Failure(TOO_LARGE, error.status);

  throw new Failure(`The dashboard answered with status ${error.status}.`, error.status);
};
