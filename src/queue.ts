/** Runs the tasks one after the other. */
export const createQueue = () => {
  let last: Promise<unknown> = Promise.resolve();

  return <Result>(task: () => Promise<Result>) => {
    const result = last.then(task, task);

    // The queue of a channel stays as long as the server, so it must not hold the last result.
    last = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  };
};

const AT_ONCE = 8;

/** Runs a few at once, because a channel can have hundreds of versions, and a version hundreds of files. */
export const runEach = async <Item, Result>(items: readonly Item[], run: (item: Item) => Promise<Result>) => {
  const results: Result[] = [];
  const failures: unknown[] = [];
  const left = [...items.entries()].reverse();

  const runNext = async () => {
    for (let next = left.pop(); next; next = left.pop()) {
      const [place, item] = next;

      try {
        results[place] = await run(item);
      } catch (error) {
        failures.push(error);
        // After a failure, the others must not start more.
        left.length = 0;
      }
    }
  };

  // Also after a failure it waits for all that run. A file that is still on its way could replace one of the next change.
  await Promise.all(Array.from({ length: AT_ONCE }, runNext));
  if (failures.length > 0) throw failures[0];

  return results;
};
