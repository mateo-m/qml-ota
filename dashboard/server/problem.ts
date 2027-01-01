/** An error whose message the person in front of the dashboard can read. */
export class Problem extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 502,
    message: string,
    /** One line for each file or fact that explains the message. */
    readonly details: readonly string[] = [],
  ) {
    super(message);
  }
}
