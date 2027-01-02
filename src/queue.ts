/** Runs the tasks one after the other. */
export const createQueue = () => {
  let last: Promise<unknown> = Promise.resolve();

  return <Result>(task: () => Promise<Result>) => {
    const result = last.then(task, task);

    last = result.catch(() => undefined);

    return result;
  };
};

const AT_ONCE = 8;

/** Runs a few at once, because a channel can have hundreds of versions, and a version hundreds of files. */
export const runEach = async <Item, Result>(items: readonly Item[], run: (item: Item) => Promise<Result>) => {
  const results: Result[] = [];
  const left = [...items.entries()].reverse();

  const runNext = async () => {
    for (let next = left.pop(); next; next = left.pop()) {
      const [place, item] = next;

      results[place] = await run(item);
    }
  };

  try {
    await Promise.all(Array.from({ length: AT_ONCE }, runNext));
  } finally {
    // After a failure, the others must not start more.
    left.length = 0;
  }

  return results;
};
