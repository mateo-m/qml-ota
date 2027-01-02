/** An error with a message for the person who asked. The dashboard answers with its status. */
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
