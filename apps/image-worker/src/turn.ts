// One conversion at a time, in the order asked (docs/design.md#memory).

/** `turn(gone)` resolves with the function that ends this turn, or with nothing when `gone` aborts before it came. */
export function createTurn() {
  let before: Promise<void> = Promise.resolve();
  return (gone: AbortSignal): Promise<(() => void) | undefined> => {
    const { promise: ended, resolve: done } = Promise.withResolvers<void>();
    const ahead = before;
    // `ahead` settles to nothing, so an ended turn keeps no hold on the ones before it.
    before = ahead.then(() => ended);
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
