/** An answer that never ends. It comes slowly, so a test that reads all of it does not fill the memory. */
export const answerEndlessly = () =>
  new Response(
    new ReadableStream({
      pull: async (stream) => {
        await Bun.sleep(5);
        stream.enqueue(new Uint8Array(4096));
      },
    }),
  );
