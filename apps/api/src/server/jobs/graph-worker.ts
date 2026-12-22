import { UNREAD } from "../../domains/graph/graph.ts";
import type { Did } from "../../domains/identity/index.ts";

/** A member to visit; `place` is where the last visit stopped in their inbox. */
type Due = { readonly did: Did; readonly attempts: number; readonly place: string | undefined; readonly lease: string };

type Visit = { readonly ok: boolean; readonly value?: string | null; readonly place?: string };

export type GraphWorkerPorts = {
  readonly take: (limit: number) => Promise<readonly Due[]>;
  /** Every member taken ends in `later` or `done`. */
  readonly later: (due: Due, attempts: number, delayMs: number, place?: string) => Promise<void>;
  readonly done: (due: Due) => Promise<void>;
  readonly sweep: () => Promise<void>;
  readonly authorized: (did: Did) => Promise<boolean>;
  readonly reconcile: (did: Did, place?: string) => Promise<Visit>;
  readonly report: (counts: { count: number; failed: number }) => void;
  /** Called at the start of each pass and after each account, so a stuck loop stops beating. */
  readonly beat?: () => void;
};

export const NOTIFIED_SWEEP_MS = 24 * 60 * 60_000;
export const UNNOTIFIED_SWEEP_MS = 10 * 60_000;
export const RETRY_MAX_MS = 60 * 60_000;
const RETRY_FIRST_MS = 30_000;
const DELIVERED_MS = 30_000;
const IDLE_MS = 2_000;
const BATCH = 20;

export function createGraphWorker(
  ports: GraphWorkerPorts,
  signal: AbortSignal,
  { sweepMs, concurrency = 2, now = Date.now }: { sweepMs: number; concurrency?: number; now?: () => number },
) {
  let nextSweep = 0;
  let failures = 0;
  const end = (due: Due, { ok, value, place }: Visit): Promise<void> => {
    const { attempts } = due;
    const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(attempts, 20));
    if (!ok) return ports.later(due, attempts + 1, wait, place);
    if (value === null) return ports.later(due, attempts, DELIVERED_MS, place);
    // Not a failure: anyone can leave something unreadable in an inbox, and backing off would delay everyone else's.
    if (value === UNREAD) return ports.later(due, 0, Math.min(sweepMs, RETRY_MAX_MS));
    return ports.done(due);
  };
  const visit = async (due: Due): Promise<boolean> => {
    const result = await ports
      .authorized(due.did)
      .then((allowed): Visit | Promise<Visit> =>
        allowed ? ports.reconcile(due.did, due.place) : { ok: true, value: "" },
      )
      .catch((): Visit => ({ ok: false, ...(due.place === undefined ? {} : { place: due.place }) }));
    // The port logs its own failure; the claim runs out, and the member comes back.
    // ast-grep-ignore: no-silent-catch
    await end(due, result).catch(() => undefined);
    return result.ok;
  };
  return {
    async step(): Promise<number> {
      if (signal.aborted) return 0;
      ports.beat?.();
      let count = 0;
      let failed = 0;
      let taken = 0;
      try {
        if (now() >= nextSweep) {
          await ports.sweep();
          nextSweep = now() + sweepMs;
        }
        const due = await ports.take(BATCH);
        taken = due.length;
        let index = 0;
        await Promise.all(
          Array.from({ length: Math.max(1, Math.min(8, concurrency)) }, async () => {
            for (let next = due[index++]; next !== undefined; next = due[index++]) {
              if (signal.aborted) {
                // ast-grep-ignore: no-silent-catch
                await ports.later(next, next.attempts, 0, next.place).catch(() => undefined);
                continue;
              }
              count++;
              if (!(await visit(next))) failed++;
              ports.beat?.();
            }
          }),
        );
        failures = 0;
      } catch {
        failures = Math.min(failures + 1, 5);
        failed++;
      }
      if (count > 0 || failed > 0) ports.report({ count, failed });
      if (failures > 0) return Math.min(300_000, 10_000 * 2 ** failures);
      return taken === BATCH ? 0 : IDLE_MS;
    },
  };
}

export async function runGraphWorker(
  ports: GraphWorkerPorts,
  signal: AbortSignal,
  options: { sweepMs: number },
): Promise<void> {
  const worker = createGraphWorker(ports, signal, options);
  while (!signal.aborted) {
    const delay = await worker.step();
    if (signal.aborted) break;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}
