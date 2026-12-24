// The members whose follows, friendships and inbox something must still be done for, in app.graph_due as `backend`: one
// row per member. The records in the members' own spaces say what; the row says that, when, and where the last visit
// stopped. The queue only says when to look (modules/graph/graph-visit.ts). A visit is counted before it starts and leaves
// the row due again, so a process that dies loses neither row nor place.
//
// `version` changes with every ask and every visit. The place column holds `visit|place`: the version of the visit under
// way, or nothing, so one that was overtaken finds another there and changes nothing. The release before this one keeps
// its claim there and moves only `due_at`, so that is compared too. Times are Postgres's.
//
// Someone who asks for a member who waits out a failure changes nothing: the visit that comes then finds the new records
// with the old ones. That is on purpose. The wait is for the member's own host, and asking it at once for each change
// would undo it. Only word from the host itself shortens it (`sooner`, shared/ingestion/waiting-hosts.ts). A follower's host that does not answer waits in the place (modules/graph/place.ts), and no visit for it.
//
// A member whose erasure began gets no new row, and one they have waits: they may still sign in and stay.
// Raw SQL: a write works out times, or depends on the row it replaces or on another table.
import { createDb, type Db, type Tx } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { Pool } from "./pool.ts";
import { parseDid, type Did } from "../../shared/identity/index.ts";

/** A visit under way. `tries` counts it; `place` is where the one before stopped in the member's inbox. */
export type GraphVisit = {
  readonly did: Did;
  readonly tries: number;
  readonly place: string | undefined;
  readonly version: string;
  readonly dueAt: string;
};

/** A visit asked for before the work that would need it; `was` and `wasVersion`: when the member was due anyway. */
export type GraphAhead = {
  readonly did: Did;
  readonly version: string;
  readonly dueAt: string;
  readonly was: string | null;
  readonly wasVersion: string | null;
};

/**
 * When a visit whose process died is made again. Longer than the 10 minutes the release before this one may ask for
 * without leaving another trace.
 */
const VISIT_MS = 12 * 60_000;
/** The wait after a failed visit: doubled from 30 seconds to an hour. */
const DOUBLINGS = 7;
/** Longer than a request's own change takes. */
const AHEAD_MS = 60_000;

export type GraphDue = ReturnType<typeof createGraphDue>;

/**
 * Has a member visited once the caller must have finished, in case it does not; null when a failure is waited out. In
 * `tx`, which may be a transaction that records what the visit is for (access-ended.ts).
 */
export async function askAhead(tx: Db | Tx, did: Did): Promise<GraphAhead | null> {
  const [row] = await tx.execute<Omit<GraphAhead, "did">>(sql`
    INSERT INTO app.graph_due AS held (did, due_at, owed_since)
    SELECT ${did}::text, at, at FROM (SELECT clock_timestamp() + ${AHEAD_MS} * interval '1 millisecond' AS at) AS asked
     WHERE app.hold_account(${did}) = 'here'
    ON CONFLICT (did) DO UPDATE
    SET due_at = LEAST(held.due_at, EXCLUDED.due_at), version = pg_catalog.gen_random_uuid()
    WHERE held.attempts = 0
    RETURNING version, due_at::text AS "dueAt", old.due_at::text AS was, old.version AS "wasVersion"`);
  return row === undefined ? null : { did, ...row };
}

export function createGraphDue(pool: Pool) {
  const db = createDb(pool);
  return {
    /** The members whose time has come, the longest waiting first. */
    due: async (limit: number): Promise<readonly Did[]> => {
      const rows = await db.execute<{ did: string }>(sql`
        SELECT did FROM app.graph_due d
         WHERE due_at <= now() AND NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = d.did)
         ORDER BY due_at LIMIT ${limit}`);
      return rows.flatMap(({ did }) => parseDid(did) ?? []);
    },
    /** Counts a visit to `did` and has them due again in case it never ends, unless they are not due. */
    begin: async (did: Did): Promise<GraphVisit | null> => {
      const version = crypto.randomUUID();
      const [row] = await db.execute<{
        tries: number;
        place: string | null;
        dueAt: string;
      }>(sql`
        UPDATE app.graph_due SET
          tries = GREATEST(tries, attempts) + 1, attempts = 0, version = ${version}::uuid,
          due_at = now() + ${VISIT_MS} * interval '1 millisecond',
          place = ${version}::text || '|' || COALESCE(substr(place, strpos(place, '|') + 1), '')
        WHERE did = ${did} AND due_at <= now()
          AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})
        RETURNING tries, NULLIF(substr(place, strpos(place, '|') + 1), '') AS place, due_at::text AS "dueAt"`);
      return row === undefined
        ? null
        : { did, version, tries: row.tries, place: row.place ?? undefined, dueAt: row.dueAt };
    },
    /** Ends a visit with nothing left to do; someone who asked meanwhile keeps the member due. */
    done: async ({ did, version, dueAt }: GraphVisit): Promise<void> => {
      await db.execute(sql`
        WITH finished AS (
          DELETE FROM app.graph_due
          WHERE did = ${did} AND split_part(place, '|', 1) = ${version}
            AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz)
        UPDATE app.graph_due SET place = NULL, tries = 0, owed_since = clock_timestamp()
        WHERE did = ${did} AND split_part(place, '|', 1) = ${version}
          AND (version <> ${version}::uuid OR due_at <> ${dueAt}::timestamptz)`);
    },
    /** Ends a visit that got somewhere and comes back in `delayMs`, or sooner when someone asked meanwhile. */
    again: async (
      { did, version, dueAt }: GraphVisit,
      { tries, delayMs, place }: { readonly tries: number; readonly delayMs: number; readonly place?: string },
    ): Promise<void> => {
      await db.execute(sql`
        UPDATE app.graph_due SET
          place = ${place === undefined ? null : `|${place}`}, tries = ${tries},
          due_at = CASE WHEN version = ${version}::uuid AND due_at = ${dueAt}::timestamptz
            THEN now() + ${delayMs} * interval '1 millisecond'
            ELSE LEAST(due_at, now() + ${delayMs} * interval '1 millisecond') END,
          owed_since = now() + ${delayMs} * interval '1 millisecond'
        WHERE did = ${did} AND split_part(place, '|', 1) = ${version}`);
    },
    /**
     * Ends a visit that failed. Until the wait is over nobody's asking brings the member back, but for `sooner`. Whether
     * someone asked while it ran, which this wait then puts off.
     */
    failed: async ({ did, version, tries }: GraphVisit, place?: string): Promise<boolean> => {
      const [row] = await db.execute<{ asked: boolean }>(sql`
        UPDATE app.graph_due SET
          place = ${place === undefined ? null : `|${place}`}, attempts = ${tries}, due_at = now() +
            least(interval '1 hour', interval '30 seconds' * power(2, least(${tries}::int - 1, ${DOUBLINGS}::int)))
        WHERE did = ${did} AND split_part(place, '|', 1) = ${version}
        RETURNING version <> ${version}::uuid AS asked`);
      return row?.asked ?? false;
    },
    /** Brings the visit of a member who waits out a failure forward to `delayMs` from now. The failures still count. */
    sooner: async (did: Did, delayMs: number): Promise<void> => {
      await db.execute(sql`
        UPDATE app.graph_due SET due_at = LEAST(due_at, now() + ${delayMs} * interval '1 millisecond')
        WHERE did = ${did} AND attempts > 0`);
    },
    /** Up to `limit` members who wait out a failure, the longest first. */
    waiting: async (limit: number): Promise<readonly Did[]> => {
      const rows = await db.execute<{ did: string }>(sql`
        SELECT did FROM app.graph_due WHERE attempts > 0 AND due_at > now() ORDER BY owed_since LIMIT ${limit}`);
      return rows.flatMap(({ did }) => parseDid(did) ?? []);
    },
    /** Has a member visited within `delayMs`. False, and nothing changed, while they wait out a failure. */
    within: async (did: Did, delayMs: number): Promise<boolean> => {
      const rows = await db.execute(sql`
        INSERT INTO app.graph_due AS held (did, due_at, owed_since)
        SELECT ${did}::text, at, at FROM (SELECT now() + ${delayMs} * interval '1 millisecond' AS at) AS asked
         WHERE app.hold_account(${did}) = 'here'
        ON CONFLICT (did) DO UPDATE
        SET due_at = LEAST(held.due_at, EXCLUDED.due_at), owed_since = LEAST(held.owed_since, EXCLUDED.owed_since),
          version = pg_catalog.gen_random_uuid()
        WHERE held.attempts = 0
        RETURNING did`);
      return rows.length > 0;
    },
    /** As `within`, now. */
    changed: async (did: Did): Promise<boolean> => {
      const rows = await db.execute(sql`
        INSERT INTO app.graph_due AS held (did)
        SELECT ${did}::text
         WHERE app.hold_account(${did}) = 'here'
        ON CONFLICT (did) DO UPDATE SET due_at = now(), owed_since = LEAST(held.owed_since, now()),
          version = pg_catalog.gen_random_uuid()
        WHERE held.attempts = 0
        RETURNING did`);
      return rows.length > 0;
    },
    ahead: (did: Did): Promise<GraphAhead | null> => askAhead(db, did),
    /**
     * Takes back what `ahead` asked for, unless someone asked or a visit began since. The version from before comes back
     * too, so one asked for within another's work does not keep that one from being taken back.
     */
    finished: async ({ did, version, dueAt, was, wasVersion }: GraphAhead): Promise<void> => {
      if (was === null)
        await db.execute(sql`
          DELETE FROM app.graph_due
          WHERE did = ${did} AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz`);
      else
        await db.execute(sql`
          UPDATE app.graph_due SET due_at = ${was}::timestamptz, version = ${wasVersion}::uuid
          WHERE did = ${did} AND version = ${version}::uuid AND due_at = ${dueAt}::timestamptz`);
    },
    /** Queues every signed-in member: what no callback or request told of is found this way. */
    sweep: async (): Promise<void> => {
      await db.execute(sql`
        INSERT INTO app.graph_due (did)
        SELECT DISTINCT did FROM app.oauth_session o
         WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = o.did)
        ON CONFLICT (did) DO NOTHING`);
    },
    /** For how many seconds the member owed a visit the longest has been, whether visits fail or are not made. */
    oldestS: async (): Promise<number> => {
      const [row] = await db.execute<{ oldestS: number }>(sql`
        SELECT coalesce(greatest(extract(epoch FROM now() - min(owed_since)), 0), 0)::int AS "oldestS"
          FROM app.graph_due d
         WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = d.did)`);
      return row?.oldestS ?? 0;
    },
  };
}
