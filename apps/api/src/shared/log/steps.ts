// What one request spent in each kind of outside call (a PDS call, the OAuth lock, a space read), added up, with the
// number of calls. Calls that overlap each count in full, so a total can pass the request's own time.
import { AsyncLocalStorage } from "node:async_hooks";

type Totals = Map<string, { ms: number; n: number }>;

const current = new AsyncLocalStorage<Totals>();

/** Runs `fn` with its own step totals. */
export const withSteps = <T>(fn: () => T): T => current.run(new Map(), fn);

/** Runs `work`, adding its time to `step` in the current request; a step that throws is counted too. */
export async function timedStep<T>(
  step: string,
  work: () => Promise<T>,
  now: () => number = () => performance.now(),
): Promise<T> {
  const totals = current.getStore();
  if (totals === undefined) return work();
  const started = now();
  try {
    return await work();
  } finally {
    const kept = totals.get(step) ?? { ms: 0, n: 0 };
    kept.ms += now() - started;
    kept.n += 1;
    totals.set(step, kept);
  }
}

/** The log line's `steps` field (`pds=120,pds-n=9`), or undefined when the request made no timed call. */
export function stepsField(): string | undefined {
  const totals = current.getStore();
  if (totals === undefined || totals.size === 0) return undefined;
  return [...totals].map(([step, { ms, n }]) => `${step}=${Math.round(ms)},${step}-n=${n}`).join(",");
}
