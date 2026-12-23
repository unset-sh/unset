// Changes to fewer people that have not finished (shared/documents/narrowing.ts), in app.page_narrowing as `backend`. Every
// change to a row names the version it read, so an answer that comes late never touches a newer ask. A row still to
// finish has its own due time: `wake` queues its page for the page job, waiting longer after each try and never
// giving up.
// Raw SQL where a write depends on the row it replaces or on the clock, or takes rows with SKIP LOCKED.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { askerOf } from "../../shared/identity/index.ts";
import {
  levelOf,
  type Narrowing,
  type Narrowings,
  type NarrowingState,
  REOPENED,
} from "../../shared/documents/narrowing.ts";
import type { Pool } from "./pool.ts";

type Row = {
  card: string;
  level: string;
  own_level: string | null;
  with_page: boolean;
  version: string;
  state: NarrowingState;
  source_cid: string | null;
  rev: string | null;
};

/** The first wait before the job looks at a row, and each later one: doubled up to about an hour. */
const FIRST_WAIT = "30 seconds";
const DOUBLINGS = 7;

/**
 * In `own_level`, the level the card's page entry gets: it gets none, as the card is deleted. A version that does not
 * know the word reads the strictest level (`levelOf`).
 */
const DELETED = "deleted";
const ownLevelOf = (change: { readonly ownLevel: Narrowing["ownLevel"]; readonly deletes?: true | undefined }) =>
  change.deletes === true ? DELETED : change.ownLevel;

const narrowingOf = (row: Row): Narrowing => ({
  card: row.card,
  level: levelOf(row.level),
  ownLevel: row.own_level === null || row.own_level === DELETED ? null : levelOf(row.own_level),
  ...(row.own_level === DELETED ? { deletes: true as const } : {}),
  withPage: row.with_page,
  version: row.version,
  state: row.state,
  sourceCid: row.source_cid,
  rev: row.rev,
});

export function createPageNarrowings(pool: Pool): Narrowings & {
  /** Queues the page of each unfinished change whose time has come. */
  wake(limit?: number): Promise<void>;
} {
  const db = createDb(pool);
  return {
    async of(did) {
      const rows = await db.execute<Row>(sql`
        SELECT card, level, own_level, with_page, version, state, source_cid, rev
          FROM app.page_narrowing WHERE did = ${did}`);
      return rows.map(narrowingOf);
    },
    async begin(did, ask) {
      const [row] = await db.execute<Row>(sql`
        INSERT INTO app.page_narrowing (did, card, level, own_level, with_page, source_cid, state, due_at)
        SELECT ${did}::text, ${ask.card}::text, ${ask.level}::text, ${ownLevelOf(ask)}::text, ${ask.withPage}::boolean,
               ${ask.sourceCid}::text, 'moving', now() + ${FIRST_WAIT}::interval
         WHERE app.hold_account(${did}, ${askerOf(did)?.userId ?? null}::uuid) = 'here'
        ON CONFLICT (did, card) DO UPDATE
          SET level = EXCLUDED.level, own_level = EXCLUDED.own_level, with_page = EXCLUDED.with_page,
            source_cid = EXCLUDED.source_cid, version = pg_catalog.gen_random_uuid(), state = EXCLUDED.state,
            due_at = EXCLUDED.due_at, attempts = 0
        RETURNING card, level, own_level, with_page, version, state, source_cid, rev`);
      if (row === undefined) throw new Error("page narrowing not recorded");
      return narrowingOf(row);
    },
    async update(did, held, to) {
      const next = { ...held, ...to };
      const [row] = await db.execute<Row>(sql`
        UPDATE app.page_narrowing
        SET level = ${next.level}, own_level = ${ownLevelOf(next)}, with_page = ${next.withPage},
          state = ${next.state}, source_cid = ${next.sourceCid}, rev = ${next.rev},
          version = CASE WHEN level = ${next.level} THEN version ELSE pg_catalog.gen_random_uuid() END,
          attempts = CASE WHEN state = ${next.state} THEN attempts ELSE 0 END,
          due_at = CASE WHEN state = ${next.state} THEN due_at ELSE now() + ${FIRST_WAIT}::interval END
        WHERE did = ${did} AND card = ${held.card} AND version = ${held.version}::uuid
        RETURNING card, level, own_level, with_page, version, state, source_cid, rev`);
      return row === undefined ? null : narrowingOf(row);
    },
    // The member's lock first: an erasure that holds it waits for no row this has.
    async clear(did, held) {
      await db.execute(sql`
        WITH account AS MATERIALIZED (SELECT app.hold_account(${did}) AS state),
        gone AS (
          DELETE FROM app.page_narrowing USING account
           WHERE did = ${did} AND card = ${held.card} AND version = ${held.version}::uuid
          RETURNING did, account.state)
        INSERT INTO app.page_narrowing (did, card, level, state, due_at)
        SELECT did, ${REOPENED}, 'public', 'finished', now() FROM gone WHERE state = 'here'
        ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid()`);
    },
    async wake(limit = 100) {
      await db.execute(sql`
        WITH due AS (
          UPDATE app.page_narrowing
          SET attempts = attempts + 1, due_at = now() + ${FIRST_WAIT}::interval * power(2, least(attempts + 1, ${DOUBLINGS}))
          WHERE (did, card) IN (
            SELECT did, card FROM app.page_narrowing
             WHERE state IN ('moving', 'settling') AND due_at <= now()
             ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
          RETURNING did)
        INSERT INTO appview.page_change (did) SELECT DISTINCT did FROM due
        ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid()`);
    },
  };
}
