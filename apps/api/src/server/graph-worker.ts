import type { Did } from "../domains/identity/index.ts";

export type GraphWorkerPorts = {
  readonly page: (after: string | undefined, limit: number) => Promise<{ dids: readonly Did[]; cursor?: string }>;
  readonly authorized: (did: Did) => Promise<boolean>;
  /** `value`, on success, names what the visit saw when nothing moved (null when something did). */
  readonly reconcile: (did: Did) => Promise<{ readonly ok: boolean; readonly value?: string | null }>;
  readonly report: (counts: { count: number; failed: number }) => void;
};

/** The longest a member whose visits keep finding the same thing waits between visits. */
export const QUIET_MAX_MS = 10 * 60_000;
const QUIET_FIRST_MS = 30_000;

/**
 * One bounded page per turn; failures never prevent other accounts from being visited. A member whose visits find the
 * same thing again is visited less often, doubling up to QUIET_MAX_MS; any change, failure or delivery resets it. Their
 * own inbox reads stay live, so the wait only delays work done for members who are away.
 */
export function createGraphWorker(ports: GraphWorkerPorts, signal: AbortSignal, concurrency = 2, now = Date.now) {
  let cursor: string | undefined;
  let failures = 0;
  const quiet = new Map<Did, { readonly seen: string; readonly streak: number; readonly due: number }>();
  let visited = new Set<Did>();
  const settle = (did: Did, result: { readonly ok: boolean; readonly value?: string | null }) => {
    const before = quiet.get(did);
    if (!result.ok || typeof result.value !== "string") {
      quiet.delete(did);
      return;
    }
    const streak = before?.seen === result.value ? before.streak + 1 : 0;
    const wait = streak === 0 ? 0 : Math.min(QUIET_MAX_MS, QUIET_FIRST_MS * 2 ** (streak - 1));
    quiet.set(did, { seen: result.value, streak, due: now() + wait });
  };
  return {
    async step(): Promise<number> {
      if (signal.aborted) return 0;
      let count = 0;
      let failed = 0;
      try {
        const page = await ports.page(cursor, 100);
        let index = 0;
        await Promise.all(
          Array.from({ length: Math.max(1, Math.min(8, concurrency)) }, async () => {
            while (!signal.aborted) {
              const did = page.dids[index++];
              if (did === undefined) return;
              visited.add(did);
              if ((quiet.get(did)?.due ?? 0) > now()) continue;
              try {
                if (!(await ports.authorized(did))) {
                  quiet.delete(did);
                  continue;
                }
                const result = await ports.reconcile(did);
                settle(did, result);
                count++;
                if (!result.ok) failed++;
              } catch {
                quiet.delete(did);
                failed++;
              }
            }
          }),
        );
        cursor = page.cursor;
        if (cursor === undefined) {
          for (const did of quiet.keys()) if (!visited.has(did)) quiet.delete(did);
          visited = new Set();
        }
      } catch {
        failed++;
      }
      ports.report({ count, failed });
      failures = failed > 0 ? Math.min(failures + 1, 5) : 0;
      return failures > 0 ? Math.min(300_000, 10_000 * 2 ** failures) : cursor === undefined ? 30_000 : 100;
    },
  };
}

/** Abort interrupts idle waiting; in-flight PDS calls settle before pools are closed. */
export async function runGraphWorker(ports: GraphWorkerPorts, signal: AbortSignal): Promise<void> {
  const worker = createGraphWorker(ports, signal);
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
