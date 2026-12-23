// Erasures as `backend` keeps them: app.erasure_pending until the retry confirms one finished, app.erased_member (written
// by member-rows.ts) after. A retry holds the account's sign-in lock, then the erasure lock; a sign-in holds the same
// sign-in lock from its callback to its session and takes the erasure lock inside it, so a member signing in again
// never races the retry that would erase them. Both locks stay held while the process is paused.
import type { ErasureId } from "../../modules/account/contracts.ts";
import type { ErasedMembers, ErasureKind, RetryOutcome } from "../../modules/account/erasure.ts";
import { ENDED } from "../../shared/documents/narrowing.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { holdAccounts } from "./access-ended.ts";
import { type LockPool, LockNamespace, lockOn } from "./lock.ts";
import type { Pool } from "./pool.ts";

/** How long after it began an erasure may still be running in its request, so the retry leaves it. */
const FIRST_RETRY = "15 minutes";
/** Members `again` reads at a time. */
const BATCH = 500;
/** A failed retry waits an hour, doubling to a day. */
const backoff = (attempts: number) => Math.min(2 ** attempts, 24);

/**
 * Forgets the erasure, unless one is still on record, and closes the page of the member who is back until its level is
 * read again: whatever was recorded for it, and any level read from it before now, is from before the erasure.
 */
const comeBack = (tx: Pool, did: Did) => tx`
  WITH back AS (
    DELETE FROM app.erased_member
     WHERE did = ${did} AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})
    RETURNING did),
  -- Whoever was being let in before the erasure is not let in after it (access-ended.ts versions).
  anew AS (
    INSERT INTO app.page_narrowing (did, card, level, state, due_at)
    SELECT did, ${ENDED}, 'public', 'finished', now() FROM back
    ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid())
  INSERT INTO app.profile_level (did, visibility, verified, read_at)
  SELECT did, 'owner-only', false, clock_timestamp() FROM back
  ON CONFLICT (did) DO UPDATE
    SET visibility = excluded.visibility, verified = excluded.verified, read_at = excluded.read_at`;

type Pending = { readonly id: ErasureId; readonly since: Date; readonly attempts: number; readonly kind: ErasureKind };

/** Runs `work` holding the account's sign-in lock (the OAuth sign-in lock's `exclusive`). */
export type SignInExclusive = <T>(did: Did, work: (lost: AbortSignal) => Promise<T>) => Promise<T>;

export function createErasedMembers(pool: Pool, lock: LockPool, signIns: SignInExclusive): ErasedMembers {
  // An erasure takes up to a minute with the calls it makes; a sign-in meanwhile waits for half of one.
  const exclusive = lockOn(lock, LockNamespace.erasure, { waitMs: 30_000, holdMs: 60_000 });
  /**
   * Records how a try at `erasure` ended, if that one is still on record: a member may have come back, or asked again,
   * since. Answers whether it was.
   */
  const settle = (did: Did, erasure: Pending, outcome: RetryOutcome, at: Date): Promise<boolean> =>
    pool.begin<boolean>(async (tx) => {
      if (outcome === "failed") {
        const waits = await tx<unknown[]>`
          UPDATE app.erasure_pending
             SET attempts = attempts + 1,
               next_at = ${at}::timestamptz + ${`${backoff(erasure.attempts)} hours`}::interval
           WHERE did = ${did} AND since = ${erasure.id}::timestamptz AND attempts = ${erasure.attempts} RETURNING 1`;
        return waits.length > 0;
      }
      const ended = await tx<unknown[]>`
        DELETE FROM app.erasure_pending WHERE did = ${did} AND since = ${erasure.id}::timestamptz RETURNING 1`;
      if (ended.length === 0) return false;
      if (outcome === "returned") await comeBack(tx, did);
      else {
        await tx`INSERT INTO app.erased_member (did) VALUES (${did}) ON CONFLICT (did) DO NOTHING`;
        await tx`DELETE FROM app.profile_level WHERE did = ${did}`;
      }
      return true;
    });
  return {
    async begin(did, kind = "deletion") {
      const [row] = await pool.begin(async (tx) => {
        // A write allowed before this one lands first, and the erasure finds what it left; none lands after.
        await holdAccounts(tx, [did]);
        return await tx<{ id: ErasureId }[]>`
        INSERT INTO app.erasure_pending AS held (did, next_at, kind)
        VALUES (${did}, now() + ${FIRST_RETRY}::interval, ${kind})
        ON CONFLICT (did) DO UPDATE
          SET since = CASE WHEN EXCLUDED.kind = 'deletion' AND held.kind <> 'deletion' THEN now() ELSE held.since END,
            next_at = CASE WHEN EXCLUDED.kind = 'deletion' THEN LEAST(held.next_at, EXCLUDED.next_at) ELSE held.next_at END,
            kind = CASE WHEN EXCLUDED.kind = 'deletion' THEN 'deletion' ELSE held.kind END
        RETURNING since::text AS id`;
      });
      if (row === undefined) throw new Error("erasure not recorded");
      return row.id;
    },
    async deleting(did) {
      const rows: unknown[] = await pool`
        SELECT 1 FROM app.erasure_pending WHERE did = ${did} AND kind = 'deletion'`;
      return rows.length > 0;
    },
    async due(at, limit) {
      const rows = (await pool`
        SELECT did FROM app.erasure_pending
         WHERE next_at <= ${at}
         ORDER BY next_at, did
         LIMIT ${limit}`) as { did: string }[];
      return rows.flatMap((row) => parseDid(row.did) ?? []);
    },
    retry(did, at, work) {
      return signIns(did, (signInLost) => {
        const erasureLost = new AbortController();
        return exclusive(
          did,
          async () => {
            const [row] = (await pool`
              SELECT since::text AS id, since, attempts, kind FROM app.erasure_pending
               WHERE did = ${did} AND next_at <= ${at}`) as Pending[];
            if (row === undefined) return "skipped";
            const held = AbortSignal.any([signInLost, erasureLost.signal]);
            const outcome = await work({ ...row, attempt: row.attempts + 1, held }).catch(() => "failed" as const);
            if (!(await settle(did, row, outcome, at))) return "skipped";
            return outcome;
          },
          () => erasureLost.abort(),
        );
      });
    },
    async again(since, work, signal) {
      const failures: unknown[] = [];
      let count = 0;
      const once = (did: Did) =>
        exclusive(did, async () => {
          // A member who came back since keeps what they stored: `returned` waits for this lock.
          const [still] = (await pool`SELECT 1 AS erased FROM app.erased_member WHERE did = ${did}`) as unknown[];
          if (still === undefined) return;
          await work(did);
          count += 1;
        });
      // The time stays Postgres's own text: a Date would drop its microseconds and pass over members.
      let after = { at: since.toISOString(), did: "\u{10FFFF}" };
      for (;;) {
        const rows = (await pool`
          SELECT did, erased_at::text AS at FROM app.erased_member
           WHERE (erased_at, did) > (${after.at}::timestamptz, ${after.did})
           ORDER BY erased_at, did
           LIMIT ${BATCH}`) as { did: string; at: string }[];
        const last = rows.at(-1);
        if (last === undefined) break;
        after = last;
        for (const did of rows.flatMap((row) => parseDid(row.did) ?? [])) {
          signal.throwIfAborted();
          await once(did).catch((cause: unknown) => void failures.push(cause));
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, `${failures.length} erased members not done again`);
      return count;
    },
    serialize: exclusive,
    returned(did, signedUp) {
      return exclusive(did, async () => {
        await pool.begin(async (tx) => {
          await tx`
            DELETE FROM app.erasure_pending
             WHERE did = ${did} AND (${signedUp} OR kind = 'abandoned')`;
          await comeBack(tx, did);
        });
      });
    },
  };
}
