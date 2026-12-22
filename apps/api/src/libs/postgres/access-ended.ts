// What members ended and is not finished (domains/graph/ended.ts), in app.access_ended as `backend`. An ask, the graph
// job's visit that finishes it and the new version of each page it closes for someone are one transaction: none of them
// is there without the others. Every later change names the version it read, so one that comes late touches no newer ask.
import { type AccessEnded, closesTheirs, type Ended, type EndedAction } from "../../domains/graph/ended.ts";
import { ENDED, REOPENED } from "../../domains/page/narrowing.ts";
import type { Did } from "../../domains/identity/index.ts";
import { askAhead, createGraphDue } from "./graph-due.ts";
import { LockNamespace } from "./lock.ts";
import type { Pool } from "./pool.ts";

type Row = Omit<Ended, "askedAt"> & { readonly askedAt: Date };
const endedOf = (row: Row): Ended => ({ ...row, askedAt: row.askedAt.toISOString() });

export function createAccessEnded(pool: Pool): AccessEnded & {
  /**
   * Has the graph job visit each signed-in member whom an unfinished ask waits for and who is not due: who asked, or
   * once their part is done the other one.
   */
  wake(): Promise<void>;
} {
  const due = createGraphDue(pool);
  return {
    async between(one, other) {
      const rows = (await pool`
        SELECT actor, other, action, version, asked_at AS "askedAt", state, attempt FROM app.access_ended
         WHERE (actor = ${one} AND other = ${other}) OR (actor = ${other} AND other = ${one})`) as Row[];
      return rows.map(endedOf);
    },
    async of(did) {
      const rows = (await pool`
        SELECT actor, other, action, version, asked_at AS "askedAt", state, attempt FROM app.access_ended
         WHERE actor = ${did} OR other = ${did} ORDER BY asked_at`) as Row[];
      return rows.map(endedOf);
    },
    async begin({ actor, other, actions, askedAt }) {
      const { rows, kept, asked } = await pool.begin(async (tx) => {
        await holdAccounts(tx, [actor, other]);
        const [gone] = (await tx`
          SELECT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${actor})
              OR EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${actor}) AS actor,
            EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${other})
              OR EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${other}) AS other`) as {
          actor: boolean;
          other: boolean;
        }[];
        if (gone === undefined) throw new Error("access end not recorded");
        if (!gone.actor) await versionChanged(tx, actor);
        if (gone.actor || gone.other) {
          const unkept = (action: EndedAction): Ended => ({
            actor,
            other,
            action,
            version: crypto.randomUUID(),
            askedAt,
            state: "pending",
            attempt: null,
          });
          return { rows: actions.map(unkept), kept: false, asked: null };
        }
        const rows: Ended[] = [];
        for (const action of actions) {
          const [row] = (await tx`
            INSERT INTO app.access_ended AS held (actor, other, action, asked_at)
            VALUES (${actor}, ${other}, ${action}, ${askedAt}::timestamptz)
            ON CONFLICT (actor, other, action) DO UPDATE
            SET version = pg_catalog.gen_random_uuid(), asked_at = EXCLUDED.asked_at, state = 'pending',
              attempt = NULL
            RETURNING actor, other, action, version, asked_at AS "askedAt", state, attempt`) as Row[];
          if (row === undefined) throw new Error("access end not recorded");
          rows.push(endedOf(row));
        }
        if (actions.some(closesTheirs)) await pageChanged(tx, other);
        return { rows, kept: true, asked: await askAhead(tx, actor) };
      });
      return {
        ended: rows,
        kept,
        finished: async () => {
          if (asked !== null) await due.finished(asked);
        },
      };
    },
    async versions(one, other) {
      const rows = (await pool`
        SELECT version FROM app.page_narrowing
         WHERE did IN (${one}, ${other}) AND card = ${ENDED} ORDER BY did`) as { version: string }[];
      return rows.map(({ version }) => version).join(" ");
    },
    async update({ actor, other, action, version }, { state, attempt }) {
      const moved = (await pool`
        UPDATE app.access_ended SET state = ${state}, attempt = ${attempt}
         WHERE actor = ${actor} AND other = ${other} AND action = ${action} AND version = ${version}::uuid
        RETURNING 1`) as unknown[];
      return moved.length > 0;
    },
    async clear({ actor, other, action, version }) {
      const gone = (await pool`
        DELETE FROM app.access_ended
         WHERE actor = ${actor} AND other = ${other} AND action = ${action} AND version = ${version}::uuid
        RETURNING 1`) as unknown[];
      return gone.length > 0;
    },
    async wake() {
      await pool`
        INSERT INTO app.graph_due (did)
        SELECT DISTINCT a.did
          FROM (SELECT CASE state WHEN 'pending' THEN actor ELSE other END AS did FROM app.access_ended
                 WHERE state <> 'conflict') a
         WHERE EXISTS (SELECT 1 FROM app.oauth_session o WHERE o.did = a.did)
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = a.did)
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}

/**
 * Until the transaction ends, nothing is recorded about `dids`, or erased of them, elsewhere. In one order, so two that
 * name the same two people never wait for each other.
 */
export async function holdAccounts(sql: Pool, dids: readonly Did[]): Promise<void> {
  for (const did of [...new Set(dids)].sort())
    await sql`SELECT pg_advisory_xact_lock(${LockNamespace.accessEnded}::int4, hashtext(${did}))`;
}

/** Gives the member who ended something a new version (`versions`), which their page's readers see too. */
async function versionChanged(sql: Pool, did: Did): Promise<void> {
  await sql`
    INSERT INTO app.page_narrowing (did, card, level, state, due_at) VALUES (${did}, ${ENDED}, 'public', 'finished', now())
    ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid()`;
}

/**
 * Gives `did`'s page a new version, the one a change to fewer people leaves (page-narrowings.ts), so that an answer read
 * before now is read again. It says nothing of who or why. Someone who is no member has no page here.
 */
async function pageChanged(sql: Pool, did: Did): Promise<void> {
  await sql`
    INSERT INTO app.page_narrowing (did, card, level, state, due_at)
    SELECT ${did}, ${REOPENED}, 'public', 'finished', now() WHERE EXISTS (SELECT 1 FROM app.member WHERE did = ${did})
    ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid()`;
}
