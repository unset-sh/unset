// Changes to fewer people that have not finished (shared/documents/narrowing.ts), in app.page_narrowing as `backend`. Every
// change to a row names the version and the state it read, so an answer that comes late never touches a newer ask, nor
// what a later turn made of the same one. A row still to
// finish has its own due time: `wake` queues its page for the page job, waiting longer after each try and never
// giving up.
// Raw SQL where a write depends on the row it replaces or on the clock, or takes rows with SKIP LOCKED.
import { compile, createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { askerOf } from "../../shared/identity/index.ts";
import {
  BEHIND,
  type Indexed,
  type LastLooks,
  levelOf,
  type Narrowing,
  type Narrowings,
  type NarrowingState,
  REOPENED,
  SENT,
  WHOLE_PAGE,
} from "../../shared/documents/narrowing.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import { authzLevel, MAIN_PAGE, narrows, PAGE_COLLECTION, type Visibility } from "../../shared/documents/visibility.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Standing } from "../../shared/authz/public-page.ts";
import { holdingAccounts, isErased } from "./access-ended.ts";
import { STANDING } from "./authorizer.ts";
import { readVisibility } from "../../shared/documents/visibility.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

type Row = {
  card: string;
  level: string;
  own_level: string | null;
  with_page: boolean;
  version: string;
  state: NarrowingState;
  source_cid: string | null;
  rev: string | null;
  known?: string | null;
};

/** Another change was recorded meanwhile, so this one was not. */
class NarrowingReplaced extends Error {
  constructor() {
    super("page narrowing replaced");
  }
}

/** How long an answer that is ready waits for what decides whether it is given; the pool ends a statement at 2 s. */
const LAST_LOOK_MS = 1_000;

/** The first wait before the job looks at a row, and each later one: doubled up to about an hour. */
const FIRST_WAIT = "30 seconds";
const DOUBLINGS = 7;

/**
 * In `own_level`, the level the card's page entry gets: it gets none, as the card is deleted. A version that does not
 * know the word reads the strictest level (`levelOf`).
 */
const DELETED = "deleted";
/** The same, while no server was asked to delete it (`Narrowing.unsent`). */
const DELETED_UNSENT = "deleted-unsent";
/** The same for one whose old version is back in the repo (`Narrowing.putBack`): the member chooses its level. */
const PUT_BACK = "put-back";
const ownLevelOf = (
  change: Pick<Narrowing, "ownLevel"> & { readonly [K in "deletes" | "unsent" | "putBack"]?: true | undefined },
) => {
  if (change.deletes === true) return change.unsent === true ? DELETED_UNSENT : DELETED;
  return change.putBack === true ? PUT_BACK : change.ownLevel;
};
const deletes = (ownLevel: string | null) => ownLevel === DELETED || ownLevel === DELETED_UNSENT;

const narrowingOf = (row: Row): Narrowing => ({
  card: row.card,
  level: levelOf(row.level),
  ownLevel: row.own_level === null || deletes(row.own_level) ? null : levelOf(row.own_level),
  ...(deletes(row.own_level) ? { deletes: true as const } : {}),
  ...(row.own_level === DELETED_UNSENT ? { unsent: true as const } : {}),
  withPage: row.with_page,
  version: row.version,
  state: row.state,
  sourceCid: row.source_cid,
  rev: row.rev,
  ...(row.own_level === PUT_BACK ? { putBack: true as const } : {}),
  ...(row.known == null ? {} : { known: row.known }),
});

/** The latest revision of the public repo of `did` that the index has anything of; null for none. */
export const reachedOf = (did: string) => sql`greatest(
  (SELECT max(k.rev) FROM appview.record k WHERE k.did = ${did}),
  (SELECT k.rev FROM appview.deletion k WHERE k.did = ${did}))`;
/** The same of anything here, a finished change included. */
export const newestOf = (did: string) => sql`greatest(${reachedOf(did)},
  (SELECT max(k.rev) FROM app.page_narrowing k WHERE k.did = ${did}))`;
/** The row of the index for what a row `n` is about, if it is about the page or a card. */
const INDEXED = sql`appview.record r ON r.did = n.did
  AND r.collection = CASE WHEN n.card = ${WHOLE_PAGE} THEN ${PAGE_COLLECTION} ELSE ${CARD_COLLECTION} END
  AND r.rkey = CASE WHEN n.card = ${WHOLE_PAGE} THEN ${MAIN_PAGE} ELSE n.card END`;

/**
 * The member's choice of who sees their page, recorded outside the page's turn, over version `over` only; null when
 * another took its place, or it is not `inTime` any more. Never for an account that is erased or being erased, whose rows go in one transaction.
 */
export async function recordLevel(
  pool: Pool,
  did: Did,
  level: Visibility,
  over: string | null,
  inTime: () => boolean = () => true,
): Promise<Narrowing | null> {
  const ask = { card: WHOLE_PAGE, level, ownLevel: null, withPage: false, sourceCid: null };
  try {
    return await pool.begin(async (tx) => {
      const db = createDb(tx);
      await compile(tx, db.execute(holdingAccounts([did])));
      if (await isErased(db, [did])) throw new Error("page narrowing: account erased");
      if (!inTime()) throw new NarrowingReplaced();
      return createPageNarrowings(tx).begin(did, ask, over);
    });
  } catch (error) {
    if (error instanceof NarrowingReplaced) return null;
    throw error;
  }
}

export function createPageNarrowings(pool: Pool): Narrowings &
  LastLooks & {
    /** Queues the page of each unfinished change whose time has come. */
    wake(limit?: number): Promise<void>;
  } {
  const db = createDb(pool);
  return {
    async of(did) {
      const rows = await db.execute<Row>(sql`
        SELECT n.card, n.level, n.own_level, n.with_page, n.version, n.state, n.source_cid, n.rev,
          CASE WHEN n.state = 'settling'
            THEN greatest(r.rev, (SELECT d.rev FROM appview.deletion d WHERE d.did = n.did)) END AS known
          FROM app.page_narrowing n LEFT JOIN ${INDEXED}
          WHERE n.did = ${did} AND n.card <> ${SENT}`);
      return rows.map(narrowingOf);
    },
    async lastLook(owner, reader) {
      // One statement sees one moment: a change and an account that ends are both in it, or both come after it.
      const [seen] = await untilAbort(
        compile<{ changes: string[]; standings: Partial<Record<string, Standing>> }[]>(
          pool,
          db.execute(sql`
            SELECT
              coalesce((SELECT jsonb_agg(version) FROM app.page_narrowing
                 WHERE did = ${owner} AND card <> ${SENT}), '[]') AS changes,
              (SELECT jsonb_object_agg(o.did, ${STANDING})
                 FROM jsonb_array_elements_text(${JSON.stringify([owner, reader ?? owner])}::text::jsonb) AS o (did)
              ) AS standings`),
        ),
        AbortSignal.timeout(LAST_LOOK_MS),
      );
      if (seen === undefined) throw new Error("no last look");
      const { changes, standings } = seen;
      return { changes, owner: standings[owner], reader: reader === undefined ? undefined : standings[reader] };
    },
    async begin(did, ask, over) {
      if (typeof over === "string") {
        // Only the row that is there with this version: an insert would bring back what somebody has cleared since.
        const [row] = await db.execute<Row>(sql`
          UPDATE app.page_narrowing
          SET level = ${ask.level}, own_level = ${ownLevelOf(ask)}, with_page = ${ask.withPage},
            source_cid = ${ask.sourceCid}, version = pg_catalog.gen_random_uuid(), state = ${ask.state ?? "moving"},
            rev = greatest(rev, ${ask.rev ?? null}), due_at = now() + ${FIRST_WAIT}::interval, attempts = 0
          WHERE did = ${did} AND card = ${ask.card} AND version = ${over}::uuid
          RETURNING card, level, own_level, with_page, version, state, source_cid, rev`);
        if (row === undefined) throw new NarrowingReplaced();
        return narrowingOf(row);
      }
      const [row] = await db.execute<Row>(sql`
        INSERT INTO app.page_narrowing (did, card, level, own_level, with_page, source_cid, state, rev, due_at)
        SELECT ${did}::text, ${ask.card}::text, ${ask.level}::text, ${ownLevelOf(ask)}::text, ${ask.withPage}::boolean,
               ${ask.sourceCid}::text, ${ask.state ?? "moving"}::text, ${ask.rev ?? null}::text, now() + ${FIRST_WAIT}::interval
         WHERE app.hold_account(${did}, ${askerOf(did)?.userId ?? null}::uuid) = 'here'
        ON CONFLICT (did, card) DO UPDATE
          SET level = EXCLUDED.level, own_level = EXCLUDED.own_level, with_page = EXCLUDED.with_page,
            source_cid = EXCLUDED.source_cid, version = pg_catalog.gen_random_uuid(), state = EXCLUDED.state,
            rev = greatest(page_narrowing.rev, EXCLUDED.rev),
            due_at = EXCLUDED.due_at, attempts = 0
          WHERE ${over === undefined}
            AND NOT (page_narrowing.state = 'finished' AND page_narrowing.own_level IS NOT DISTINCT FROM ${DELETED}
                     AND EXCLUDED.own_level IS DISTINCT FROM ${DELETED})
        RETURNING card, level, own_level, with_page, version, state, source_cid, rev`);
      if (row === undefined) throw new NarrowingReplaced();
      return narrowingOf(row);
    },
    async update(did, held, to) {
      const next = { ...held, ...to };
      const [row] = await db.execute<Row>(sql`
        UPDATE app.page_narrowing
        SET level = ${next.level}, own_level = ${ownLevelOf(next)}, with_page = ${next.withPage},
          state = ${next.state}, source_cid = ${next.sourceCid}, rev = greatest(rev, ${next.rev}),
          version = CASE WHEN level = ${next.level} THEN version ELSE pg_catalog.gen_random_uuid() END,
          attempts = CASE WHEN state = ${next.state} THEN attempts ELSE 0 END,
          due_at = CASE WHEN state = ${next.state} THEN due_at ELSE now() + ${FIRST_WAIT}::interval END
        WHERE did = ${did} AND card = ${held.card} AND version = ${held.version}::uuid AND state = ${held.state}
        RETURNING card, level, own_level, with_page, version, state, source_cid, rev`);
      return row === undefined ? null : narrowingOf(row);
    },
    // The member's lock first: an erasure that holds it waits for no row this has.
    async clear(did, held, { upTo, opened } = {}) {
      const theirs = sql`did = ${did} AND card = ${held.card} AND version = ${held.version}::uuid
        AND page_narrowing.state = ${held.state}`;
      const last = sql`greatest(rev, ${upTo ?? null}::text)`;
      const [kept] = await db.execute<{ version: string }>(sql`
        WITH account AS MATERIALIZED (SELECT app.hold_account(${did}) AS state),
        kept AS (
          UPDATE app.page_narrowing SET state = 'finished', own_level = NULL,
            level = CASE WHEN card = ${WHOLE_PAGE} THEN 'public' ELSE level END, with_page = false, source_cid = ${opened ?? null},
            rev = ${last}, version = pg_catalog.gen_random_uuid()
            FROM account WHERE ${theirs} AND ${last} IS NOT NULL
          RETURNING did, version, account.state),
        gone AS (
          DELETE FROM app.page_narrowing USING account WHERE ${theirs} AND ${last} IS NULL
          RETURNING did, account.state),
        reopened AS (
          INSERT INTO app.page_narrowing (did, card, level, state, due_at)
          SELECT did, ${REOPENED}, 'public', 'finished', now()
            FROM (SELECT did, state FROM kept UNION ALL SELECT did, state FROM gone) ended WHERE state = 'here'
          ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid())
        SELECT version FROM kept`);
      return kept?.version ?? null;
    },
    async sending(did, head) {
      const [row] = await db.execute(sql`
        INSERT INTO app.page_narrowing (did, card, level, state, source_cid, due_at)
        SELECT ${did}, ${SENT}, 'public', 'finished', ${head}, now()
         WHERE app.hold_account(${did}, ${askerOf(did)?.userId ?? null}::uuid) = 'here'
        ON CONFLICT (did, card) DO UPDATE SET source_cid = EXCLUDED.source_cid
        RETURNING did`);
      if (row === undefined) throw new Error("page narrowing: account gone");
    },
    async sentOn(did) {
      const [row] = await db.execute<{ head: string }>(sql`
        SELECT source_cid AS head FROM app.page_narrowing WHERE did = ${did} AND card = ${SENT}`);
      return row?.head;
    },
    async known(did) {
      const [row] = await db.execute<{
        newest: string | null;
        reached: string | null;
        level: string | null;
        page: object | null;
        confirmed: boolean | null;
        indexed: Record<string, Indexed>;
      }>(sql`
        SELECT ${newestOf(did)} AS newest, ${reachedOf(did)} AS reached,
          (SELECT visibility FROM app.profile_level WHERE did = ${did} AND read_at > '-infinity') AS level,
          (SELECT value FROM appview.record
            WHERE did = ${did} AND collection = ${PAGE_COLLECTION} AND rkey = ${MAIN_PAGE}) AS page,
          (SELECT NOT unconfirmed FROM appview.record
            WHERE did = ${did} AND collection = ${PAGE_COLLECTION} AND rkey = ${MAIN_PAGE}) AS confirmed,
          (SELECT coalesce(jsonb_object_agg(CASE WHEN r.collection = ${PAGE_COLLECTION} THEN ${WHOLE_PAGE} ELSE r.rkey END,
                    jsonb_build_object('cid', r.cid, 'since', r.since_rev, 'live', r.seen_live)), '{}')
             FROM appview.record r WHERE r.did = ${did} AND NOT r.unconfirmed
              AND (r.collection = ${CARD_COLLECTION} OR (r.collection = ${PAGE_COLLECTION} AND r.rkey = ${MAIN_PAGE}))
          ) AS indexed`);
      if (row === undefined) throw new Error("postgres: nothing known");
      const recorded = row.level === null ? null : levelOf(row.level);
      const page = row.page === null ? null : readVisibility(row.page);
      // One that may be deleted since is not believed where it says more people than were last known to see it.
      const doubted =
        row.confirmed === false && recorded !== null && page !== null && narrows(authzLevel(page), recorded);
      const level = page === null || doubted ? recorded : page;
      return {
        repo: row.newest === null ? null : { newest: row.newest, reached: row.reached },
        level,
        indexed: new Map(Object.entries(row.indexed)),
      };
    },
    async behind(did, at) {
      if (at === null)
        return void (await db.execute(sql`DELETE FROM app.page_narrowing WHERE did = ${did} AND card = ${BEHIND}`));
      const [row] = await db.execute(sql`
        INSERT INTO app.page_narrowing (did, card, level, state, rev, due_at)
        SELECT ${did}, ${BEHIND}, ${at.level}, 'finished', ${at.rev}, now()
         WHERE app.hold_account(${did}, ${askerOf(did)?.userId ?? null}::uuid) = 'here'
        ON CONFLICT (did, card) DO UPDATE SET rev = EXCLUDED.rev, level = EXCLUDED.level
        RETURNING did`);
      if (row === undefined) throw new Error("page narrowing: account gone");
    },
    async wake(limit = 100) {
      await db.execute(sql`
        WITH due AS MATERIALIZED (
          SELECT did, card FROM app.page_narrowing
           WHERE state IN ('moving', 'settling') AND due_at <= now()
           ORDER BY due_at LIMIT ${limit} FOR UPDATE SKIP LOCKED),
        taken AS (
          UPDATE app.page_narrowing AS held
          SET attempts = attempts + 1, due_at = now() + ${FIRST_WAIT}::interval * power(2, least(attempts + 1, ${DOUBLINGS}))
          FROM due WHERE held.did = due.did AND held.card = due.card
          RETURNING held.did)
        INSERT INTO appview.page_change (did) SELECT DISTINCT did FROM taken
        ON CONFLICT (did) DO UPDATE SET due_at = now(), version = pg_catalog.gen_random_uuid()`);
    },
  };
}
