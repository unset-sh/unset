// The code lockout's count, kept in Better Auth's verification table under `codeFailuresKey`. An attempt is counted
// before its code is checked, under a per-member advisory lock, so wrong codes sent at once cannot share one count.
// An email code is written under the same kind of lock, so sends at once cannot both pass the one-a-minute check.
import { eq, sql } from "drizzle-orm";
import { LockNamespace } from "../postgres/lock.ts";
import { codeFailuresKey } from "./better-auth.ts";
import type { AuthDatabase } from "./database.ts";
import { verification } from "./schema.ts";

export type CodeAttempts = {
  /** Counts one attempt and answers true, or answers false when the member already made `limit` in the window. */
  readonly reserve: (userId: string, limit: number, windowS: number) => Promise<boolean>;
  /** Takes back an attempt that checked no code. */
  readonly release: (userId: string) => Promise<void>;
  readonly clear: (userId: string) => Promise<void>;
  /**
   * Writes `value` at `key` for `ttlS` in place of the row there, unless that one was written under `gapS` ago (its
   * expiry less `ttlS`). True when written.
   */
  readonly replace: (key: string, value: string, ttlS: number, gapS: number) => Promise<boolean>;
};

type Tx = Parameters<Parameters<AuthDatabase["db"]["transaction"]>[0]>[0];

export function createCodeAttempts({ db }: AuthDatabase): CodeAttempts {
  /** Runs `run` under `key`'s lock with the live row there, if any. */
  const locked = <T>(key: string, run: (tx: Tx, live: typeof verification.$inferSelect | undefined) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LockNamespace.codeAttempts}::int4, hashtext(${key}))`);
      const rows = await tx.select().from(verification).where(eq(verification.identifier, key));
      return run(
        tx,
        rows.find((row) => row.expiresAt.getTime() > Date.now()),
      );
    });
  /** Moves the member's live count to `next(count)` under the lock; null leaves it. The window starts again with `windowS`. */
  const step = (userId: string, next: (count: number) => number | null, windowS?: number) => {
    const key = codeFailuresKey(userId);
    return locked(key, async (tx, live) => {
      const count = next(live === undefined ? 0 : Number(live.value) || 0);
      if (count === null) return false;
      await tx.delete(verification).where(eq(verification.identifier, key));
      const expiresAt = windowS === undefined ? live?.expiresAt : new Date(Date.now() + windowS * 1000);
      if (count > 0 && expiresAt !== undefined)
        await tx.insert(verification).values({ identifier: key, value: String(count), expiresAt });
      return true;
    });
  };
  return {
    reserve: (userId, limit, windowS) => step(userId, (count) => (count >= limit ? null : count + 1), windowS),
    release: async (userId) => void (await step(userId, (count) => (count > 0 ? count - 1 : null))),
    clear: async (userId) =>
      void (await db.delete(verification).where(eq(verification.identifier, codeFailuresKey(userId)))),
    replace: (key, value, ttlS, gapS) =>
      locked(key, async (tx, live) => {
        if (live !== undefined && Date.now() < live.expiresAt.getTime() - (ttlS - gapS) * 1000) return false;
        await tx.delete(verification).where(eq(verification.identifier, key));
        await tx.insert(verification).values({ identifier: key, value, expiresAt: new Date(Date.now() + ttlS * 1000) });
        return true;
      }),
  };
}
