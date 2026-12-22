/** `work`, or `otherwise` once `ms` have passed, while `work` runs on unheard; without `ms` it waits for `work`. */
export async function within<T>(work: Promise<T>, ms: number | undefined, otherwise: T): Promise<T> {
  if (ms === undefined) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => (timer = setTimeout(resolve, ms, otherwise)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
