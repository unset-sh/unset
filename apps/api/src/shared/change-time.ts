// The time one change to a member's things has in all: every call it makes to a member's server or a space's host, tries
// again included, and its waits for its turn. A change holds a database connection meanwhile, so a server that never
// answers must not keep it for as long as each of its calls may take (docs/decisions/0026).
import { AsyncLocalStorage } from "node:async_hooks";

/** Less than web waits for an answer (30 s), with the look at who is signed in before it. */
export const CHANGE_MS = 20_000;

/** How long each call to someone else's server may hold up a removal, whose own part is done by then. */
const BRIEF_MS = 3_000;

/** `job`: nobody waits for it. */
export type ChangeTime = { readonly deadline: AbortSignal; readonly deadlineAt: number; readonly job?: true };

const current = new AsyncLocalStorage<ChangeTime>();

/** Runs `work` as one change, or as part of the one it is in. */
export const inChangeTime = <T>(work: () => Promise<T>, ms = CHANGE_MS): Promise<T> =>
  current.getStore() === undefined
    ? current.run({ deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms }, work)
    : work();

/** Runs `work`, for which nobody waits, until `stop` or for `ms`: a job stops asking servers when it is stopped. */
export const untilStopped = <T>(stop: AbortSignal, ms: number, work: () => Promise<T>): Promise<T> =>
  current.run(
    { deadline: AbortSignal.any([stop, AbortSignal.timeout(ms)]), deadlineAt: performance.now() + ms, job: true },
    work,
  );

/**
 * Runs `work`, a call to someone else's server that ends something with them, for a few seconds at most of the change it
 * is in. What it does not get to is the graph job's, which gives it the time it needs.
 */
export function briefly<T>(work: () => Promise<T>): Promise<T> {
  const time = changeTime();
  if (time === undefined || time.job === true) return work();
  const deadline = AbortSignal.any([time.deadline, AbortSignal.timeout(BRIEF_MS)]);
  return current.run({ deadline, deadlineAt: Math.min(time.deadlineAt, performance.now() + BRIEF_MS) }, work);
}

/**
 * Runs `work`, which goes on after whoever began it was answered or serves others too, with a time of its own: the change
 * it was begun in ends for that change alone.
 */
export const inOwnTime = <T>(work: () => Promise<T>, ms = CHANGE_MS): Promise<T> =>
  current.run({ deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms }, work);

/** Waits for `work`, which others began, but no longer than the change that waits may take. */
export async function untilChangeEnds(work: Promise<unknown>): Promise<void> {
  const time = changeTime();
  if (time === undefined) return void (await work);
  const { promise: over, resolve } = Promise.withResolvers<void>();
  const end = () => resolve();
  if (time.deadline.aborted) return;
  time.deadline.addEventListener("abort", end, { once: true });
  await Promise.race([work, over]).finally(() => time.deadline.removeEventListener("abort", end));
}

/** `group`, each of whose functions runs as one change. */
export const eachInChangeTime = <G extends Readonly<Record<string, (...args: never[]) => Promise<unknown>>>>(
  group: G,
) =>
  Object.fromEntries(
    Object.entries(group).map(([name, run]) => [name, (...args: never[]) => inChangeTime(() => run(...args))]),
  ) as G;

/** When the change that runs now has to be over; undefined outside one. */
export const changeTime = (): ChangeTime | undefined => current.getStore();

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** `fetch`, whose requests end with the change that makes them. */
export const fetchInTime =
  (ask: Fetch): Fetch =>
  (input, init) => {
    const time = changeTime();
    if (time === undefined) return ask(input, init);
    const own = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    return ask(input, { ...init, signal: own ? AbortSignal.any([own, time.deadline]) : time.deadline });
  };
