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
