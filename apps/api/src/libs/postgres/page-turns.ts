// A turn on a member's page: one writer at a time for the page, its cards and their audience copies, in every process. The
// turn is a lease, as the PDS refuses a save that comes too late: the public repo by its head, the private and audience
// spaces by their fence. A sign-in from before the fence may not write one, so its turn also holds the page's lock,
// which a paused process keeps (docs/decisions/0026).
import { AsyncLocalStorage } from "node:async_hooks";
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { Logger } from "../../shared/log/index.ts";
import { type HoldLock, LockNamespace, lockNumber, lockOn, REQUEST_QUEUE_MS } from "./lock.ts";
import type { Pool } from "./pool.ts";
import { type Lease, LeaseError, type LeaseTimes, withLease } from "./work-lease.ts";

type PageTurnDeps = {
  readonly log: Logger;
  readonly pool: Pool;
  /** Where leases are asked for. */
  readonly lockPool: Pool;
  /** Where the page's lock is held. */
  readonly pageLockPool: Pool;
  /** Whether the spaces refuse this member's late saves: their grant may write the fence, or nothing can be written. */
  readonly fenced: (did: string) => Promise<boolean>;
};

const LOOK_AGAIN_MS = 250;

export function createPageTurns(
  { log, pool, lockPool, pageLockPool, fenced }: PageTurnDeps,
  { waitMs = 5_000, ...times }: LeaseTimes = {},
) {
  const db = createDb(pool);
  const turns = new AsyncLocalStorage<{ readonly lease: Lease; readonly locked: boolean }>();
  const lock = lockOn({ pool: pageLockPool, log }, LockNamespace.pageAudience, {
    waitMs,
    queueMs: REQUEST_QUEUE_MS,
    // A change to a whole page may take minutes.
    share: { servers: [], leaves: 1 },
  });

  /**
   * Waits until nobody holds the page's lock: a turn from before the member's grant could write the fence may still have
   * a save on its way, which no fence stops. After it, whatever this turn reads is what that save left.
   */
  async function lockFree(did: string): Promise<void> {
    const until = performance.now() + waitMs;
    for (;;) {
      const [row] = await db.execute<{ free: boolean }>(sql`
        SELECT pg_try_advisory_xact_lock(${lockNumber(LockNamespace.pageAudience, did)}::bigint) AS free`);
      if (row?.free === true) return;
      if (performance.now() >= until) throw new LeaseError("lease.busy");
      await Bun.sleep(LOOK_AGAIN_MS);
    }
  }

  const hold: HoldLock = (did, work, onLost) =>
    withLease(
      { pool: lockPool, log },
      LockNamespace.pageAudience,
      did,
      async (lease) => {
        if (onLost !== undefined) lease.signal.addEventListener("abort", onLost, { once: true });
        if (await fenced(did)) {
          await lockFree(did);
          return turns.run({ lease, locked: false }, () => work(lease.stillHeld));
        }
        return lock(
          did,
          (locked) =>
            turns.run({ lease, locked: true }, () => work(async () => (await locked()) && (await lease.stillHeld()))),
          onLost,
        );
      },
      { waitMs, ...times },
    );

  return {
    hold,
    /** Whether somebody has the page's turn now, in any process. */
    taken: async (did: string): Promise<boolean> => {
      const [row] = await db.execute(sql`
        SELECT 1 FROM app.work_lease
         WHERE namespace = ${LockNamespace.pageAudience}::int4 AND key = ${did} AND expires_at > clock_timestamp()`);
      return row !== undefined;
    },
    /** Whether this turn holds the page's lock too, so that its saves may go without the fence. */
    locked: (): boolean => turns.getStore()?.locked === true,
    /** `write` in one transaction with the check that this turn is still on. Throws, with nothing written, if it is not. */
    within: <T>(write: (tx: Pool) => Promise<T>): Promise<T> => {
      const turn = turns.getStore();
      if (turn === undefined) return Promise.reject(new LeaseError("lease.lost"));
      return turn.lease.within(pool, write);
    },
  };
}
