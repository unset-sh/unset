// Erasures as `backend` keeps them: app.erasure_pending until the retry confirms one finished, app.erased_member (written
// by member-rows.ts) after. A retry holds the account's sign-in lock, then the erasure lock; a sign-in holds the same
// sign-in lock from its callback to its session and takes the erasure lock inside it, so a member signing in again
// never races the retry that would erase them.
import { compile, createDb } from "@unset-sh/db";
import type { ErasedMembers, ErasureKind } from "../../modules/account/erasure.ts";
import { ENDED } from "../../shared/documents/narrowing.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { type LockPool, LockNamespace, withAdvisoryLock } from "./lock.ts";
import { repoLeft } from "./left-repos.ts";
import type { Pool } from "./pool.ts";

/** How long after it began an erasure may still be running in its request, so the retry leaves it. */
const FIRST_RETRY = "15 minutes";
/** A deletion this young may still be running in its request (user-erasure.ts allows it 20 seconds). */
const RUNNING = "1 minute";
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

/** Runs `work` holding the account's sign-in lock (the OAuth sign-in lock's `exclusive`). */
export type SignInExclusive = <T>(did: Did, work: (lost: AbortSignal) => Promise<T>) => Promise<T>;

export function createErasedMembers(pool: Pool, lock: LockPool, signIns: SignInExclusive): ErasedMembers {
  const db = createDb(pool);
  const exclusive = <T>(did: Did, work: () => Promise<T>, onLost?: () => void) =>
    withAdvisoryLock(lock, LockNamespace.erasure, did, work, {
      waitMs: 30_000,
      holdMs: 60_000,
      keepAlive: true,
      ...(onLost === undefined ? {} : { onLost }),
    });
  return {
    async begin(did, kind = "deletion") {
      await pool`
        INSERT INTO app.erasure_pending (did, next_at, kind) VALUES (${did}, now() + ${FIRST_RETRY}::interval, ${kind})
        ON CONFLICT (did) DO UPDATE
          SET since = now(), next_at = LEAST(app.erasure_pending.next_at, EXCLUDED.next_at), kind = 'deletion'
          WHERE EXCLUDED.kind = 'deletion'`;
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
          SELECT since, attempts, kind FROM app.erasure_pending WHERE did = ${did} AND next_at <= ${at}`) as {
              since: Date;
              attempts: number;
              kind: ErasureKind;
            }[];
            if (row === undefined) return "skipped";
            const held = AbortSignal.any([signInLost, erasureLost.signal]);
            const outcome = await work({ since: row.since, kind: row.kind, attempt: row.attempts + 1, held }).catch(
              () => "failed" as const,
            );
            if (outcome === "done")
              await pool.begin(async (tx) => {
                await tx`DELETE FROM app.erasure_pending WHERE did = ${did}`;
                await tx`INSERT INTO app.erased_member (did) VALUES (${did}) ON CONFLICT (did) DO NOTHING`;
                await compile(tx, db.execute(repoLeft(did)));
                await tx`DELETE FROM app.profile_level WHERE did = ${did}`;
              });
            else if (outcome === "returned")
              await pool.begin(async (tx) => {
                await tx`DELETE FROM app.erasure_pending WHERE did = ${did}`;
                await comeBack(tx, did);
              });
            else
              await pool`
            UPDATE app.erasure_pending
               SET attempts = attempts + 1, next_at = ${at}::timestamptz + ${`${backoff(row.attempts)} hours`}::interval
             WHERE did = ${did}`;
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
             WHERE did = ${did} AND (${signedUp} OR NOT (kind = 'deletion' AND since > now() - ${RUNNING}::interval))`;
          await comeBack(tx, did);
        });
      });
    },
  };
}
