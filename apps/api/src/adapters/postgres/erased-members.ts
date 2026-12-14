// Erasures as `backend` keeps them: app.erasure_pending until the retry confirms one finished, app.erased_member (written
// by member-rows.ts) after. Each DID's retry and sign-in take the same advisory lock, so a member signing in again
// never races the retry that would erase them.
import type { ErasedMembers } from "../../domains/account/erasure.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { type LockPool, LockNamespace, withAdvisoryLock } from "./lock.ts";
import type { Pool } from "./pool.ts";

/** How long after it began an erasure may still be running in its request, so the retry leaves it. */
const FIRST_RETRY = "15 minutes";
/** A failed retry waits an hour, doubling to a day. */
const backoff = (attempts: number) => Math.min(2 ** attempts, 24);

export function createErasedMembers(pool: Pool, lock: LockPool): ErasedMembers {
  const exclusive = <T>(did: Did, work: () => Promise<T>) =>
    withAdvisoryLock(lock, LockNamespace.erasure, did, work, { waitMs: 30_000, holdMs: 60_000 });
  return {
    async begin(did) {
      await pool`
        INSERT INTO app.erasure_pending (did, next_at) VALUES (${did}, now() + ${FIRST_RETRY}::interval)
        ON CONFLICT (did) DO NOTHING`;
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
      return exclusive(did, async () => {
        const [row] = (await pool`
          SELECT since, attempts FROM app.erasure_pending WHERE did = ${did} AND next_at <= ${at}`) as {
          since: Date;
          attempts: number;
        }[];
        if (row === undefined) return "skipped";
        const outcome = await work(row.since).catch(() => "failed" as const);
        if (outcome === "done") await pool`DELETE FROM app.erasure_pending WHERE did = ${did}`;
        else
          await pool`
            UPDATE app.erasure_pending
               SET attempts = attempts + 1, next_at = ${at}::timestamptz + ${`${backoff(row.attempts)} hours`}::interval
             WHERE did = ${did}`;
        return outcome;
      });
    },
    returned(did) {
      return exclusive(did, async () => {
        await pool.begin(async (tx) => {
          await tx`DELETE FROM app.erasure_pending WHERE did = ${did}`;
          await tx`DELETE FROM app.erased_member WHERE did = ${did}`;
        });
      });
    },
  };
}
