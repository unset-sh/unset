// The time one read, or one change to a member's things, has in all: every call it makes to a member's server or a
// space's host, tries again included, and its waits for its turn. A change holds a database connection meanwhile, so a server that never
// answers must not keep it for as long as each of its calls may take (docs/decisions/0026).
import { AsyncLocalStorage } from "node:async_hooks";

/** Less than web waits for an answer (30 s), with the look at who is signed in before it. */
export const CHANGE_MS = 20_000;

/**
 * How long one read of what not everyone may see takes at most, from before the first credential to the last look. The
 * 30 s that docs/trust-boundaries.md gives someone who was taken off a list, less the 8 s web adds to a page
 * (web's extras.ts).
 */
export const READ_MS = 22_000;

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

/**
 * Runs `work`, a whole read for one reader, and gives what it found, or `late()` once its time is over: whatever comes
 * after that is thrown away. Every call in it to a member's server or a space's host ends by then too.
 */
export async function inReadTime<T, L>(work: () => Promise<T>, late: () => L, ms = READ_MS): Promise<T | L> {
  const time: ChangeTime = { deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
  const { promise: over, resolve } = Promise.withResolvers<void>();
  time.deadline.addEventListener("abort", () => resolve(), { once: true });
  const isOver = () => timeIsOver(time);
  try {
    const found = await Promise.race([current.run(time, work).then((value) => ({ value })), over]);
    return found === undefined || isOver() ? late() : found.value;
  } catch (error) {
    if (isOver()) return late();
    throw error;
  }
}

/** The end of a call that may take `ms`, and no longer than what it is part of. */
export function withinTime(ms: number): AbortSignal {
  const [own, time] = [AbortSignal.timeout(ms), changeTime()];
  return time === undefined ? own : AbortSignal.any([own, time.deadline]);
}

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

/** Whether `time` is over. The clock decides: the signal comes later when the process is busy. */
export const timeIsOver = (time: Pick<ChangeTime, "deadline" | "deadlineAt">): boolean =>
  time.deadline.aborted || performance.now() >= time.deadlineAt;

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
