// One conversion at a time, in the order asked (docs/design.md#memory).

/** `turn(gone)` resolves with the function that ends this turn, or with nothing when `gone` aborts before it came. */
export function createTurn() {
  let before: Promise<unknown> = Promise.resolve();
  return (gone: AbortSignal): Promise<(() => void) | undefined> => {
    const { promise: ended, resolve: done } = Promise.withResolvers<void>();
    const ahead = before;
    before = Promise.all([ahead, ended]);
    return new Promise((start) => {
      const leave = () => {
        done();
        start(undefined);
      };
      if (gone.aborted) return leave();
      gone.addEventListener("abort", leave, { once: true });
      void ahead.then(() => {
        gone.removeEventListener("abort", leave);
        start(() => done());
      });
    });
  };
}
