/** Runs the tasks one after the other. */
export const createQueue = () => {
  let last: Promise<unknown> = Promise.resolve();

  return <Result>(task: () => Promise<Result>) => {
    const result = last.then(task, task);

    last = result.catch(() => undefined);

    return result;
  };
};
