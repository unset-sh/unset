import type { Did } from "../domains/identity/index.ts";
import type { PageChange } from "../adapters/postgres/page-changes.ts";

export type PageSyncPorts = {
  readonly take: (limit: number) => Promise<readonly PageChange[]>;
  readonly later: (change: PageChange, delayMs: number) => Promise<void>;
  readonly sync: (did: Did) => Promise<boolean>;
  readonly report: (counts: { count: number; failed: number; dropped: number }) => void;
  /** Called at the start of each pass and after each change, so a stuck loop stops beating. */
  readonly beat?: () => void;
};

export const PAGE_SYNC_ATTEMPTS = 8;
const IDLE_MS = 5_000;
const RETRY_FIRST_MS = 30_000;

export async function syncPageChanges(ports: PageSyncPorts, limit = 50): Promise<number> {
  const changes = await ports.take(limit);
  let failed = 0;
  let dropped = 0;
  for (const change of changes) {
    const synced = await ports.sync(change.did).catch(() => false);
    if (!synced) {
      failed++;
      if (change.attempts + 1 >= PAGE_SYNC_ATTEMPTS) dropped++;
      else await ports.later(change, RETRY_FIRST_MS * 2 ** change.attempts);
    }
    ports.beat?.();
  }
  if (changes.length > 0) ports.report({ count: changes.length, failed, dropped });
  return changes.length;
}

export async function runPageSync(ports: PageSyncPorts, signal: AbortSignal): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    ports.beat?.();
    let delay = IDLE_MS;
    try {
      const count = await syncPageChanges(ports);
      failures = 0;
      if (count > 0) delay = 0;
    } catch {
      failures = Math.min(failures + 1, 5);
      delay = IDLE_MS * 2 ** failures;
    }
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
