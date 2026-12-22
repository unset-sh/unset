import type { Did } from "../../domains/identity/index.ts";
import type { PageFinished } from "../../domains/page/finish-narrowings.ts";
import type { Logger } from "../../shared/log/index.ts";
import { NOTIFIED_SWEEP_MS } from "./graph-worker.ts";

type Change = { readonly did: Did; readonly attempts: number; readonly lease: string };

/**
 * How one try at a page ended. `cards`: its level is right in both stores, and a card stayed where it was. `unread`: the
 * page could not be read, so its level may be out of date; `closed`: nor for a day, and it is its owner's alone from now
 * on. `unsettled`: a store or the page's lock failed, so OpenFGA may hold another level than Postgres.
 */
export type PageSync = "done" | "cards" | "unread" | "closed" | "unsettled";

export type PageSyncPorts = {
  readonly take: (limit: number) => Promise<readonly Change[]>;
  readonly done: (change: Change) => Promise<void>;
  readonly later: (change: Change, delayMs: number) => Promise<void>;
  readonly sweep: () => Promise<void>;
  /** Work done before each pass; it reports its own failures. */
  readonly before?: () => Promise<void>;
  /** Never throws. */
  readonly sync: (did: Did) => Promise<PageSync>;
  readonly report: (counts: PageSyncCounts) => void;
  /** Called at the start of each pass and after each change, so a stuck loop stops beating. */
  readonly beat?: () => void;
};

/** `kept`: out of tries, and queued all the same because its level is not known to be right. */
type PageSyncCounts = { count: number; failed: number; dropped: number; kept: number; closed: number };

/** Tries after which cards that stay where they are are let go; a level that is not known to be right never is. */
export const PAGE_SYNC_ATTEMPTS = 8;
const IDLE_MS = 5_000;
const RETRY_FIRST_MS = 30_000;
/** A day of tries (24.5 hours). An unread page is closed by then, so a PDS that never comes back is asked less often. */
const DAY_ATTEMPTS = 30;
const DAY_RETRY_MS = 6 * 60 * 60_000;

/** Doubles up to 64 minutes. */
const retryDelay = (tries: number) =>
  tries >= DAY_ATTEMPTS ? DAY_RETRY_MS : RETRY_FIRST_MS * 2 ** (Math.min(tries, PAGE_SYNC_ATTEMPTS) - 1);

export const reportPageSync =
  (log: Logger) =>
  ({ count, failed, dropped, kept, closed }: PageSyncCounts): void => {
    log.info("page.sync_done", { count });
    if (failed > 0) log.warn("page.sync_failed", { count: failed });
    if (dropped > 0) log.error("page.sync_dropped", { count: dropped });
    if (kept > 0) log.error("page.level_unsettled", { count: kept });
    if (closed > 0) log.error("page.closed_unread", { count: closed });
  };

/**
 * One page's sync for the graph worker, all of it under the page's own lock: OpenFGA is brought to the level Postgres
 * holds, which needs nothing from the member's PDS, then the page's unfinished changes are carried on, both stores
 * brought to the level its record holds, and its cards moved to match (domains/page/finish-narrowings.ts). A page that stays unread for a day is closed: its level is a day old, and the index the page is shown
 * from is no better, since both missed the same change. Postgres closes it whether OpenFGA answers or not.
 */
export const syncPage =
  ({
    whose,
    repair,
    finish,
    close,
    locked,
    failed,
  }: {
    readonly whose: (did: Did) => Promise<"member" | "erased" | "outsider">;
    readonly repair: (did: Did) => Promise<void>;
    readonly finish: (did: Did) => Promise<PageFinished>;
    /** Closes the page once it has gone unread for a day; whether it did. */
    readonly close: (did: Did) => Promise<boolean>;
    readonly locked: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
    readonly failed: () => void;
  }): PageSyncPorts["sync"] =>
  async (did) => {
    const repaired = () =>
      repair(did).then(
        () => true,
        () => {
          failed();
          return false;
        },
      );
    try {
      return await locked(did, async () => {
        const owner = await whose(did);
        if (owner === "outsider") return "done";
        const settled = await repaired();
        if (owner === "erased") return settled ? "done" : "unsettled";
        const finished = await finish(did);
        if (finished !== "unread") return finished;
        if (!(await close(did))) return settled ? "unread" : "unsettled";
        await repaired();
        return "closed";
      });
    } catch {
      failed();
      return "unsettled";
    }
  };

export async function syncPageChanges(ports: PageSyncPorts, limit = 50): Promise<number> {
  const changes = await ports.take(limit);
  const counts = { count: changes.length, failed: 0, dropped: 0, kept: 0, closed: 0 };
  for (const change of changes) {
    const tries = change.attempts + 1;
    const ended = await ports.sync(change.did);
    const last = tries >= PAGE_SYNC_ATTEMPTS;
    if (ended !== "done") counts.failed++;
    if (ended === "closed") counts.closed++;
    if (ended === "cards" && last) counts.dropped++;
    else if (ended !== "done" && last) counts.kept++;
    if (ended === "done" || (ended === "cards" && last)) await ports.done(change);
    else await ports.later(change, retryDelay(tries));
    ports.beat?.();
  }
  if (changes.length > 0) ports.report(counts);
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
      await ports.before?.();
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
