// How many conversions may decode at once: a heavy picture takes every place, so it never runs beside another.

/** `take(count)` resolves, in the order asked, once `count` places are free, with the function that gives them back. */
export function createPlaces(total: number) {
  let free = total;
  const waiting: { readonly count: number; readonly go: () => void }[] = [];
  const serve = () => {
    while (waiting[0] !== undefined && waiting[0].count <= free) {
      free -= waiting[0].count;
      waiting.shift()?.go();
    }
  };
  return (count: number): Promise<() => void> =>
    new Promise((resolve) => {
      const giveBack = () => {
        free += count;
        serve();
      };
      waiting.push({ count, go: () => resolve(giveBack) });
      serve();
    });
}
