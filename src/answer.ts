/** Reads the answer of a host, or gives null when it has more bytes. A host that somebody broke into can send without an end, which would fill the memory. */
export const readAtMost = async ({ body }: { readonly body: ReadableStream<Uint8Array> | null }, most: number) => {
  const pieces: Uint8Array[] = [];
  let length = 0;

  if (!body) return Buffer.alloc(0);

  // The early return also ends the download.
  for await (const piece of body) {
    length += piece.length;
    if (length > most) return null;
    pieces.push(piece);
  }

  return Buffer.concat(pieces);
};

/** Why a host gives no answer, for a person. The code is for a search. */
export const explainSilence = (error: unknown, milliseconds: number) => {
  if (!(error instanceof Error)) return "There is no connection to it.";
  if (error.name === "TimeoutError") return `It did not answer for ${milliseconds / 1000} seconds.`;

  return `There is no connection to it${"code" in error ? ` (${String(error.code)})` : ""}.`;
};
