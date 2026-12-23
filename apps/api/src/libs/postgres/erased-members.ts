// Erasures as `backend` keeps them: app.erasure_pending until the retry confirms one finished, app.erased_member (written
// by member-rows.ts) after. A retry holds the account's sign-in turn, then the erasure's; a sign-in holds the same
// sign-in turn from its callback to its session and takes the erasure's inside it, so a member signing in again
// never races the retry that would erase them. Both are leases, which end while a process sleeps: whatever an erasure
// deletes late names the erasure it began with, the version it read, or the user it is about (docs/decisions/0026).
// Raw SQL: each write depends on the row it finds, and the leases and the clock are Postgres's own.
import { createDb, type Tx } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { ErasureId } from "../../modules/account/contracts.ts";
import type { ErasedMembers, ErasureKind, RetryOutcome } from "../../modules/account/erasure.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { holdingAccounts } from "./access-ended.ts";
import { repoLeft } from "./left-repos.ts";
import { type LockPool, LockNamespace } from "./lock.ts";
import type { Pool } from "./pool.ts";
import { leaseOn } from "./work-lease.ts";

/** How long after it began an erasure may still be running in its request, so the retry leaves it. */
const FIRST_RETRY = "15 minutes";
/** What was on its way when a member was erased has landed by then, so nothing is left after a cleaning later than this. */
const SETTLED_AFTER = "24 hours";
/** A cleaning still not done by then has failed for days. */
const OVERDUE_AFTER = "7 days";
/** Members `again` reads at a time. */
const BATCH = 500;
/** A failed retry waits an hour, doubling to a day. */
const backoff = (attempts: number) => Math.min(2 ** attempts, 24);

/**
 * Keeps `did` as erased, from now, and has the index reader see to Tap's copy of their repo. Erased before and never
 * agreed since, the row is there already: its time moves, and what their plugins left is due again. It goes in before
 * their installations are deleted, as it keeps which plugins those name.
 * It goes when its member agrees to the terms (migration agreed_comes_back).
 */
export async function recordErased(tx: Tx, did: Did): Promise<void> {
  await tx.execute(sql`
    INSERT INTO app.erased_member AS kept (did, plugins)
    VALUES (${did}, ARRAY(SELECT plugin FROM app.plugin_installation WHERE did = ${did}))
    ON CONFLICT (did) DO UPDATE SET erased_at = now(), settled = false,
      plugins = ARRAY(SELECT DISTINCT unnest(kept.plugins || excluded.plugins))`);
  await tx.execute(repoLeft(did));
}

type Pending = {
  readonly id: ErasureId;
  readonly since: Date;
  readonly attempts: number;
  readonly kind: ErasureKind;
  readonly userId: string | null;
};

/** Runs `work` holding the account's sign-in turn (the OAuth sign-in lock's `exclusive`). */
export type SignInExclusive = <T>(did: Did, work: (lost: AbortSignal) => Promise<T>) => Promise<T>;

export function createErasedMembers(pool: Pool, lock: LockPool, signIns: SignInExclusive): ErasedMembers {
  const db = createDb(pool);
  // An erasure takes up to a minute with the calls it makes; whoever agrees to the terms meanwhile waits for half of one.
  const exclusive = leaseOn(lock, LockNamespace.erasure, { waitMs: 30_000, totalMs: 5 * 60_000 });
  /**
   * Records how a try at `erasure` ended, if that one is still on record: a member may have come back, or asked again,
   * since. Answers whether it was.
   */
  const settle = (did: Did, erasure: Pending, outcome: RetryOutcome, at: Date): Promise<boolean> =>
    db.transaction(async (tx) => {
      if (outcome === "failed") {
        const waits = await tx.execute(sql`
          UPDATE app.erasure_pending
             SET attempts = attempts + 1,
               next_at = ${at}::timestamptz + ${`${backoff(erasure.attempts)} hours`}::interval
           WHERE did = ${did} AND since = ${erasure.id}::timestamptz AND attempts = ${erasure.attempts} RETURNING 1`);
        return waits.length > 0;
      }
      const ended = await tx.execute(sql`
        DELETE FROM app.erasure_pending WHERE did = ${did} AND since = ${erasure.id}::timestamptz RETURNING 1`);
      if (ended.length === 0) return false;
      if (outcome === "done") {
        await recordErased(tx, did);
        await tx.execute(sql`DELETE FROM app.profile_level WHERE did = ${did}`);
      }
      return true;
    });
  return {
    async begin(did, asked) {
      return db.transaction(async (tx) => {
        // A write allowed before this one lands first, and the erasure finds what it left; none lands after.
        await tx.execute(holdingAccounts([did]));
        if (asked?.request !== undefined) {
          // A cancel that came first took it, and one that comes now waits for this transaction and finds nothing.
          const [taken] = await tx.execute<{ taken: boolean }>(
            sql`SELECT app.take_deletion_request(${did}, ${asked.request}) AS taken`,
          );
          if (taken?.taken !== true) throw new Error("erasure: the deletion request is gone");
        }
        const [row] = await tx.execute<{ id: ErasureId; userId: string | null }>(sql`
          INSERT INTO app.erasure_pending AS held (did, next_at, kind)
          VALUES (${did}, now() + ${FIRST_RETRY}::interval, 'deletion')
          ON CONFLICT (did) DO UPDATE
            SET since = CASE WHEN held.kind = 'deletion' THEN held.since ELSE now() END,
              next_at = LEAST(held.next_at, EXCLUDED.next_at), kind = 'deletion'
          RETURNING since::text AS id, user_id AS "userId"`);
        if (row === undefined) throw new Error("erasure not recorded");
        // Asked for before a sleep, and carried out by another copy since: the account they have now stays.
        if (asked !== undefined && row.userId !== asked.userId)
          throw new Error("erasure: the account is another user's");
        return row.id;
      });
    },
    queueAbandoned(did) {
      return db.transaction(async (tx) => {
        await tx.execute(holdingAccounts([did]));
        // One already queued stays as it is, so a failing erasure keeps its spacing between tries.
        const [row] = await tx.execute<{ queued: boolean }>(sql`
          WITH still AS MATERIALIZED (SELECT app.sign_up_abandoned(${did}) AS abandoned),
          added AS (
            INSERT INTO app.erasure_pending (did, next_at, kind)
            SELECT ${did}, now() + ${FIRST_RETRY}::interval, 'abandoned' FROM still WHERE abandoned
            ON CONFLICT (did) DO NOTHING)
          SELECT abandoned AS queued FROM still`);
        return row?.queued === true;
      });
    },
    async queued() {
      return (await db.execute<{ did: string }>(sql`SELECT did FROM app.erasure_pending`)).map((row) => row.did);
    },
    async deleting(did) {
      const rows = await db.execute(sql`
        SELECT 1 FROM app.erasure_pending WHERE did = ${did} AND kind = 'deletion'`);
      return rows.length > 0;
    },
    async onRecord(did, erasure) {
      const rows = await db.execute(sql`
        SELECT 1 FROM app.erasure_pending WHERE did = ${did} AND since = ${erasure}::timestamptz`);
      return rows.length > 0;
    },
    async leaving(did) {
      return (await db.execute(sql`SELECT 1 FROM app.account_leaving WHERE did = ${did}`)).length > 0;
    },
    async due(at, limit) {
      const rows = await db.execute<{ did: string }>(sql`
        SELECT did FROM app.erasure_pending
         WHERE next_at <= ${at}
         ORDER BY next_at, did
         LIMIT ${limit}`);
      return rows.flatMap((row) => parseDid(row.did) ?? []);
    },
    retry(did, at, work) {
      return signIns(did, (signInLost) => {
        const erasureLost = new AbortController();
        return exclusive(
          did,
          async () => {
            const [row] = await db.execute<Pending>(sql`
              SELECT since::text AS id, since, attempts, kind, user_id AS "userId" FROM app.erasure_pending
               WHERE did = ${did} AND next_at <= ${at}`);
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
    async again(work, signal) {
      const failures: unknown[] = [];
      let count = 0;
      const once = (did: Did) =>
        exclusive(did, async () => {
          // A member who came back since keeps what they stored: `returned` waits for this lock.
          const [gone] = await db.execute<{ late: boolean; at: string; plugins: string[] }>(sql`
            SELECT erased_at <= now() - ${SETTLED_AFTER}::interval AS late, erased_at::text AS at, plugins
              FROM app.erased_member WHERE did = ${did}`);
          if (gone === undefined) return;
          let back = false;
          // The row goes in the transaction in which they agree to the terms, before anything of theirs is stored.
          const still = async () => {
            const rows = await db.execute(sql`SELECT 1 FROM app.erased_member WHERE did = ${did}`);
            back = rows.length === 0;
            return !back;
          };
          try {
            await work(did, still, gone.plugins);
          } catch (cause) {
            if (back) return;
            throw cause;
          }
          if (gone.late)
            await db.execute(sql`
              UPDATE app.erased_member SET settled = true, plugins = '{}' WHERE did = ${did} AND erased_at = ${gone.at}::timestamptz`);
          count += 1;
        });
      // The time stays Postgres's own text: a Date would drop its microseconds and pass over members.
      let after = { at: "-infinity", did: "" };
      for (;;) {
        const rows = await db.execute<{ did: string; at: string }>(sql`
          SELECT did, erased_at::text AS at FROM app.erased_member
           WHERE NOT settled AND (erased_at, did) > (${after.at}::timestamptz, ${after.did})
           ORDER BY erased_at, did
           LIMIT ${BATCH}`);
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
    async overdue() {
      const [row] = await db.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM app.erased_member
         WHERE NOT settled AND erased_at <= now() - ${OVERDUE_AFTER}::interval`);
      return row?.count ?? 0;
    },
    serialize: exclusive,
    returned(did, signedUp) {
      return exclusive(did, async () => {
        await db.execute(sql`
          DELETE FROM app.erasure_pending
           WHERE did = ${did} AND (${signedUp} OR kind = 'abandoned')`);
      });
    },
  };
}
