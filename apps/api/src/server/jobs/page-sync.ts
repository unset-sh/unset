import type { Did } from "../../domains/identity/index.ts";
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
  /** `tries`: how many this page has had, this one included. Never throws. */
  readonly sync: (did: Did, tries: number) => Promise<PageSync>;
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
/**
 * The try that closes a page nobody could read, a day after the first (24.5 hours): long enough for a PDS that is down
 * for hours to come back, and the longest a page made private elsewhere meanwhile may stay open here.
 */
const UNREAD_ATTEMPTS = 30;
/** From then on: the page is closed, so a PDS that never comes back costs little and holds up no other page. */
const UNREAD_RETRY_MS = 6 * 60 * 60_000;

/** Doubles up to 64 minutes. */
const retryDelay = (tries: number) =>
  tries >= UNREAD_ATTEMPTS ? UNREAD_RETRY_MS : RETRY_FIRST_MS * 2 ** (Math.min(tries, PAGE_SYNC_ATTEMPTS) - 1);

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
 * holds, which needs nothing from the member's PDS, then both to the level the page's record holds, then its cards are
 * moved to match. A page that stays unread for a day is closed: its level is a day old, and the index the page is shown
 * from is no better, since both missed the same change.
 */
export const syncPage =
  ({
    repair,
    sync,
    rehome,
    close,
    locked,
    failed,
  }: {
    /** False when there is no page to sync: the member is erased, or was never one. */
    readonly repair: (did: Did) => Promise<boolean>;
    /** False when the page could not be read, or its level not recorded. */
    readonly sync: (did: Did) => Promise<boolean>;
    readonly rehome: (did: Did) => Promise<number>;
    /** Closes the page unless it was read within a day; whether it did. */
    readonly close: (did: Did) => Promise<boolean>;
    readonly locked: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
    readonly failed: () => void;
  }): PageSyncPorts["sync"] =>
  async (did, tries) => {
    try {
      return await locked(did, async () => {
        if (!(await repair(did))) return "done";
        if (await sync(did)) {
          const left = await rehome(did).catch(() => {
            failed();
            return 1;
          });
          return left === 0 ? "done" : "cards";
        }
        if (tries < UNREAD_ATTEMPTS || !(await close(did))) return "unread";
        await repair(did);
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
    const ended = await ports.sync(change.did, tries);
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
