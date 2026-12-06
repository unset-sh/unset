import type { Did } from "../domains/identity/index.ts";

export type GraphWorkerPorts = {
  readonly page: (after: string | undefined, limit: number) => Promise<{ dids: readonly Did[]; cursor?: string }>;
  readonly authorized: (did: Did) => Promise<boolean>;
  readonly reconcile: (did: Did) => Promise<{ readonly ok: boolean }>;
  readonly report: (counts: { count: number; failed: number }) => void;
};

/** One bounded page per turn; failures never prevent other accounts from being visited. */
export function createGraphWorker(ports: GraphWorkerPorts, signal: AbortSignal, concurrency = 2) {
  let cursor: string | undefined;
  let failures = 0;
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
              try {
                if (!(await ports.authorized(did))) continue;
                const result = await ports.reconcile(did);
                count++;
                if (!result.ok) failed++;
              } catch {
                failed++;
              }
            }
          }),
        );
        cursor = page.cursor;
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
