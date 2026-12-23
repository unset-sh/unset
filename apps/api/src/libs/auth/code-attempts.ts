// The code lockout's count, kept in Better Auth's verification table under `codeFailuresKey`. An attempt is counted
// before its code is checked, under a per-member advisory lock, so wrong codes sent at once cannot share one count.
// An email code is written and judged under the same kind of lock, so sends at once cannot both pass the one-a-minute
// check and a wrong try never puts an older code back in place of a newer one,
// and the codes mailed to one address are counted the same way, so sends at once cannot pass its daily cap.
import { eq, sql } from "drizzle-orm";
import { LockNamespace } from "../postgres/lock.ts";
import { codeFailuresKey } from "./better-auth.ts";
import type { AuthDatabase } from "./database.ts";
import { verification } from "@unset-sh/db/auth-schema";

export type Judged<T> = { readonly result: T; readonly keep?: string };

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
  /**
   * Judges the live value at `key` (undefined: none) and leaves `keep` in its place, for the time it had left, or
   * nothing. No `replace` comes in between, so a value judged late never takes the place of a newer one.
   */
  readonly judge: <T>(key: string, by: (value: string | undefined) => Judged<T>) => Promise<T>;
  /**
   * Counts one use of `key` and answers true, or answers false when it was used `limit` times in the window that its
   * first use started. Unlike `reserve`, a use does not start the window again.
   */
  readonly spend: (key: string, limit: number, windowS: number) => Promise<boolean>;
  /** Takes back one use of `key`, keeping its window. */
  readonly refund: (key: string) => Promise<void>;
};

type Tx = Parameters<Parameters<AuthDatabase["db"]["transaction"]>[0]>[0];

export function createCodeAttempts({ db }: AuthDatabase): CodeAttempts {
  /** Runs `run` under `key`'s lock with the live row there, if any. */
  const locked = <T>(key: string, run: (tx: Tx, live: typeof verification.$inferSelect | undefined) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LockNamespace.codeAttempts}::int4, hashtext(${key}))`);
      const rows = await tx.select().from(verification).where(eq(verification.identifier, key));
      const live = rows.find((row) => row.expiresAt.getTime() > Date.now());
      return run(tx, live);
    });
  /**
   * Moves `key`'s live count to `next(count)` under the lock; null leaves it. With `restart`, the window starts again
   * with `windowS`; otherwise only a count with no live window starts one.
   */
  const step = (key: string, next: (count: number) => number | null, windowS?: number, restart = true) =>
    locked(key, async (tx, live) => {
      const count = next(live === undefined ? 0 : Number(live.value) || 0);
      if (count === null) return false;
      await tx.delete(verification).where(eq(verification.identifier, key));
      const expiresAt =
        windowS === undefined || (!restart && live !== undefined)
          ? live?.expiresAt
          : new Date(Date.now() + windowS * 1000);
      if (count > 0 && expiresAt !== undefined)
        await tx.insert(verification).values({ identifier: key, value: String(count), expiresAt });
      return true;
    });
  const up = (limit: number) => (count: number) => (count >= limit ? null : count + 1);
  const down = (count: number) => (count > 0 ? count - 1 : null);
  return {
    reserve: (userId, limit, windowS) => step(codeFailuresKey(userId), up(limit), windowS),
    release: async (userId) => void (await step(codeFailuresKey(userId), down)),
    clear: async (userId) =>
      void (await db.delete(verification).where(eq(verification.identifier, codeFailuresKey(userId)))),
    replace: (key, value, ttlS, gapS) =>
      locked(key, async (tx, live) => {
        if (live !== undefined && Date.now() < live.expiresAt.getTime() - (ttlS - gapS) * 1000) return false;
        await tx.delete(verification).where(eq(verification.identifier, key));
        await tx.insert(verification).values({ identifier: key, value, expiresAt: new Date(Date.now() + ttlS * 1000) });
        return true;
      }),
    judge: (key, by) =>
      locked(key, async (tx, live) => {
        const { result, keep } = by(live?.value);
        await tx.delete(verification).where(eq(verification.identifier, key));
        if (keep !== undefined && live !== undefined)
          await tx.insert(verification).values({ identifier: key, value: keep, expiresAt: live.expiresAt });
        return result;
      }),
    spend: (key, limit, windowS) => step(key, up(limit), windowS, false),
    refund: async (key) => void (await step(key, down)),
  };
}
