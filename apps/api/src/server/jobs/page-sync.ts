import type { Did } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { NOTIFIED_SWEEP_MS } from "./graph-worker.ts";

type Change = { readonly did: Did; readonly attempts: number; readonly lease: string };

export type PageSyncPorts = {
  readonly take: (limit: number) => Promise<readonly Change[]>;
  readonly done: (change: Change) => Promise<void>;
  readonly later: (change: Change, delayMs: number) => Promise<void>;
  readonly sweep: () => Promise<void>;
  /** Brings OpenFGA to the level Postgres holds, which needs no answer from the member's PDS (wiring/authz.ts). */
  readonly repair: (did: Did) => Promise<"level" | "erased">;
  readonly sync: (did: Did) => Promise<boolean>;
  readonly report: (counts: PageSyncCounts) => void;
  /** Called at the start of each pass and after each change, so a stuck loop stops beating. */
  readonly beat?: () => void;
};

/** `unsettled`: out of tries, and kept all the same because a level may still stand wrong in OpenFGA. */
type PageSyncCounts = { count: number; failed: number; dropped: number; unsettled: number };

export const PAGE_SYNC_ATTEMPTS = 8;
const IDLE_MS = 5_000;
const RETRY_FIRST_MS = 30_000;

export const reportPageSync =
  (log: Logger) =>
  ({ count, failed, dropped, unsettled }: PageSyncCounts): void => {
    log.info("page.sync_done", { count });
    if (failed > 0) log.warn("page.sync_failed", { count: failed });
    if (dropped > 0) log.error("page.sync_dropped", { count: dropped });
    if (unsettled > 0) log.error("page.level_unsettled", { count: unsettled });
  };

/**
 * One page's sync for the graph worker: the authorizer's copy of its level, then its cards moved to match, under the
 * page's own lock. False when either is not done, a card stayed where it was or the lock could not be held or was
 * lost, so the change is tried again; one that threw is also `failed`.
 */
export const syncPage =
  ({
    sync,
    rehome,
    locked,
    failed,
  }: {
    readonly sync: (did: Did) => Promise<boolean>;
    readonly rehome: (did: Did) => Promise<number>;
    readonly locked: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
    readonly failed: () => void;
  }) =>
  async (did: Did): Promise<boolean> => {
    try {
      return await locked(did, async () => (await sync(did)) && (await rehome(did)) === 0);
    } catch {
      failed();
      return false;
    }
  };

export async function syncPageChanges(ports: PageSyncPorts, limit = 50): Promise<number> {
  const changes = await ports.take(limit);
  let failed = 0;
  let dropped = 0;
  let unsettled = 0;
  for (const change of changes) {
    const repaired = () => ports.repair(change.did).catch(() => null);
    const level = await repaired();
    // An erased member has no page to sync, only a level that must not be left behind.
    const synced = level === "erased" || (level === "level" && (await ports.sync(change.did).catch(() => false)));
    if (synced) await ports.done(change);
    else {
      failed++;
      const last = change.attempts + 1 >= PAGE_SYNC_ATTEMPTS;
      // The sync that failed may have left OpenFGA behind, so it is brought up to date before the change is let go.
      if (last && (await repaired()) !== null) {
        dropped++;
        await ports.done(change);
      } else {
        if (last) unsettled++;
        await ports.later(change, RETRY_FIRST_MS * 2 ** Math.min(change.attempts, PAGE_SYNC_ATTEMPTS - 1));
      }
    }
    ports.beat?.();
  }
  if (changes.length > 0) ports.report({ count: changes.length, failed, dropped, unsettled });
  return changes.length;
}

export async function runPageSync(
  ports: PageSyncPorts,
  signal: AbortSignal,
  { sweepMs = NOTIFIED_SWEEP_MS, now = Date.now }: { sweepMs?: number; now?: () => number } = {},
): Promise<void> {
  let failures = 0;
  let nextSweep = 0;
  while (!signal.aborted) {
    ports.beat?.();
    let delay = IDLE_MS;
    try {
      if (now() >= nextSweep) {
        await ports.sweep();
        nextSweep = now() + sweepMs;
      }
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
