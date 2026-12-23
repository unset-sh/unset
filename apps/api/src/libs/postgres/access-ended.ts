// What members ended and is not finished (modules/graph/contracts.ts), in app.access_ended as `backend`. An ask, the graph
// job's visit that finishes it and the new version of each page it closes for someone are one transaction: none of them
// is there without the others. Every later change names the version it read, so one that comes late touches no newer ask.
// Raw SQL: a write depends on the row it replaces or on another table, and the locks are Postgres's own.
import { createDb, type Db, type Tx } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import {
  type AccessEnded,
  type AdmittingList,
  type Closing,
  closesTheirs,
  type Ended,
  type EndedAction,
  GIVES_UP,
  type Seen,
  TO_TELL,
} from "../../modules/graph/contracts.ts";
import { ENDED, REOPENED } from "../../shared/documents/narrowing.ts";
import type { Did } from "../../shared/identity/index.ts";
import { askAhead, createGraphDue } from "./graph-due.ts";
import { LockNamespace } from "./lock.ts";
import type { Pool } from "./pool.ts";

type Row = Omit<Ended, "askedAt" | "record"> & { readonly askedAt: Date; readonly record: string | null };
const endedOf = ({ askedAt, record, ...row }: Row): Ended => ({
  ...row,
  askedAt: askedAt.toISOString(),
  record: record === null ? undefined : (JSON.parse(record) as Seen),
});
/** A stale admission has an ending's columns, and only its action and the two people mean anything. */
const closingOf = (row: Row): Closing => endedOf(row);

/** `record` as it is kept; another app may write a time or an id of any length, and then only its time counts. */
const recordText = (seen: Seen | undefined): string | null => {
  const text = seen === undefined ? null : JSON.stringify(seen);
  return text !== null && text.length <= 512 ? text : null;
};

const ADMIT = {
  "sh.unset.space.followers": "admit_followers",
  "sh.unset.space.friends": "admit_friends",
  "sh.unset.space.chosen": "admit_chosen",
} as const satisfies Record<AdmittingList, string>;
const listOf = (action: string): AdmittingList =>
  (Object.keys(ADMIT) as AdmittingList[]).find((list) => ADMIT[list] === action) ?? "sh.unset.space.followers";

/**
 * How old a note is when its list is looked at again, and after the last of these forgotten. A PDS finishes a write
 * whose sender is gone (@atproto/xrpc-server `createHandlerInternal`), so nothing here says when one has landed. The first
 * is past our own call (15 seconds, ../atproto/pds/space-client.ts `context`). The second is past the 5 minutes Node gives
 * a request to arrive (`requestTimeout`) and the 5 seconds the PDS tries a busy database for. The last is for a server
 * that stood still in the middle of it.
 */
const LOOKS_S = [45, 10 * 60, 24 * 60 * 60];
/** Until a note of `ageS` is looked at again; null when it is old enough to be forgotten. */
const nextLookMs = (ageS: number): number | null => {
  const at = LOOKS_S.find((look) => ageS < look);
  return at === undefined ? null : Math.ceil((at - ageS) * 1000);
};

export function createAccessEnded(pool: Pool): AccessEnded & {
  /**
   * Has the graph job visit each signed-in member whom an unfinished ask waits for and who is not due: who asked, or
   * once their part is done the other one.
   */
  wake(): Promise<void>;
} {
  const db = createDb(pool);
  const due = createGraphDue(pool);
  return {
    async between(one, other) {
      const rows = await db.execute<Row>(sql`
        SELECT actor, other, action, version, asked_at AS "askedAt", state, attempt, record FROM app.access_ended a
         WHERE ((actor = ${one} AND other = ${other}) OR (actor = ${other} AND other = ${one}))
           AND (action NOT LIKE 'admit%' OR state = 'stale')`);
      return rows.map(closingOf);
    },
    async of(did) {
      const rows = await db.execute<Row>(sql`
        SELECT actor, other, action, version, asked_at AS "askedAt", state, attempt, record FROM app.access_ended a
         WHERE (actor = ${did} OR other = ${did})
           AND (action NOT LIKE 'admit%' OR state = 'stale')
         ORDER BY asked_at`);
      return rows.map(closingOf);
    },
    async begin({ actor, other, actions, askedAt, records = {}, since }) {
      const begun = await db.transaction(async (tx) => {
        await tx.execute(holdingAccounts([actor, other]));
        if (since !== undefined && versionsIn(await standing(tx, actor, other)) !== since) return null;
        for (const action of actions) {
          await outdated(tx, actor, other, GIVES_UP[action].own);
          await outdated(tx, other, actor, GIVES_UP[action].theirs);
        }
        const gone = { actor: await isErased(tx, [actor]), other: await isErased(tx, [other]) };
        if (!gone.actor) await versionChanged(tx, actor);
        const left = versionsIn(await standing(tx, actor, other));
        if (gone.actor || gone.other) {
          const unkept = (action: EndedAction): Ended => ({
            actor,
            other,
            action,
            version: crypto.randomUUID(),
            askedAt,
            state: "pending",
            attempt: null,
            record: records[action],
          });
          return { rows: actions.map(unkept), kept: false, since: left, asked: null };
        }
        const rows: Ended[] = [];
        for (const action of actions) {
          const [row] = await tx.execute<Row>(sql`
            INSERT INTO app.access_ended AS held (actor, other, action, asked_at, record)
            VALUES (${actor}, ${other}, ${action}, ${askedAt}::timestamptz, ${recordText(records[action])}::text)
            ON CONFLICT (actor, other, action) DO UPDATE
            SET version = pg_catalog.gen_random_uuid(), asked_at = EXCLUDED.asked_at, state = 'pending',
              -- The same ask again, with nothing new to end: who was to be told still is.
              attempt = CASE WHEN held.attempt = ${TO_TELL[action]} AND coalesce(EXCLUDED.record, 'null') = 'null'
                THEN held.attempt END,
              -- Nothing there any more: what was meant before may still be on the other person's list.
              record = CASE WHEN EXCLUDED.record = 'null' THEN held.record ELSE EXCLUDED.record END
            RETURNING actor, other, action, version, asked_at AS "askedAt", state, attempt, record`);
          if (row === undefined) throw new Error("access end not recorded");
          rows.push(endedOf(row));
        }
        if (actions.some(closesTheirs)) await pageChanged(tx, other);
        return { rows, kept: true, since: left, asked: await askAhead(tx, actor) };
      });
      if (begun === null) return null;
      const { rows, asked, ...rest } = begun;
      return {
        ...rest,
        ended: rows,
        finished: async () => {
          if (asked !== null) await due.finished(asked);
        },
      };
    },
    async versions(one, other) {
      return versionsIn(await standing(db, one, other));
    },
    async admitting({ owner, person, list, since, made }) {
      const action = ADMIT[list];
      const asked = await db.transaction(async (tx) => {
        await tx.execute(holdingAccounts([owner, person]));
        const now = await standing(tx, owner, person);
        if (now.erased || now.since !== since) return null;
        const [row] = await tx.execute<{ version: string; alone: boolean }>(sql`
          INSERT INTO app.access_ended AS held (actor, other, action, asked_at, attempt)
          VALUES (${owner}, ${person}, ${action}, clock_timestamp(), ${made})
          ON CONFLICT (actor, other, action) DO UPDATE
          -- Another write to the list may still be on its way, so this one's end is not the end of both.
          SET version = pg_catalog.gen_random_uuid(), asked_at = EXCLUDED.asked_at, state = 'pending',
            attempt = EXCLUDED.attempt
          RETURNING version, old.version IS NULL AS alone`);
        if (row === undefined) throw new Error("admission not recorded");
        return { ...row, visit: await askAhead(tx, owner) };
      });
      if (asked === null) return null;
      const forget = (tx: Db | Tx) =>
        tx.execute(sql`
        DELETE FROM app.access_ended WHERE actor = ${owner} AND other = ${person} AND action = ${action}
          AND version = ${asked.version}::uuid RETURNING 1`);
      const unasked = async () => {
        if (asked.visit !== null) await due.finished(asked.visit);
      };
      return {
        takenOff: async () => {
          if (asked.alone && (await forget(db)).length > 0) await unasked();
        },
        stands: async (settled) => {
          const found = await db.transaction(async (tx) => {
            await tx.execute(holdingAccounts([owner, person]));
            const now = await standing(tx, owner, person, { action, version: asked.version });
            if (now.erased) return "ended";
            // Another attempt took its place, or it was checked already.
            if (now.note === null) return now.since === since ? "left" : "ended";
            if (now.note === "stale") return "ended";
            if (!asked.alone || !settled) return "left";
            await forget(tx);
            return "checked";
          });
          if (found === "checked") await unasked();
          return found !== "ended";
        },
      };
    },
    async admissions(owner) {
      const rows = await db.execute<{
        other: Did;
        action: string;
        version: string;
        state: string;
        attempt: string | null;
        ageS: number;
      }>(sql`
        SELECT other, action, version, state, attempt,
          extract(epoch FROM clock_timestamp() - asked_at)::float8 AS "ageS"
          FROM app.access_ended WHERE actor = ${owner} AND action LIKE 'admit%' ORDER BY asked_at`);
      return rows.map(({ other, action, version, state, attempt, ageS }) => ({
        owner,
        person: other,
        list: listOf(action),
        version,
        made: attempt,
        stale: state === "stale",
        againMs: nextLookMs(ageS),
      }));
    },
    async forget({ owner, person, list, version, stale }) {
      const gone = await db.execute(sql`
        DELETE FROM app.access_ended WHERE actor = ${owner} AND other = ${person} AND action = ${ADMIT[list]}
          AND version = ${version}::uuid AND (state = 'stale') = ${stale} RETURNING 1`);
      return gone.length > 0;
    },
    async update({ actor, other, action, version }, { state, attempt }) {
      const moved = await db.execute(sql`
        UPDATE app.access_ended SET state = ${state}, attempt = ${attempt}
         WHERE actor = ${actor} AND other = ${other} AND action = ${action} AND version = ${version}::uuid
        RETURNING 1`);
      return moved.length > 0;
    },
    async tellLater({ actor, other, action }) {
      // One statement for whichever version there is: an ask that comes right after it keeps the note (`begin`).
      const noted = await db.execute(sql`
        UPDATE app.access_ended SET attempt = ${TO_TELL[action]}
         WHERE actor = ${actor} AND other = ${other} AND action = ${action} AND state = 'pending'
        RETURNING 1`);
      return noted.length > 0;
    },
    async clear({ actor, other, action, version }) {
      const gone = await db.execute(sql`
        DELETE FROM app.access_ended
         WHERE actor = ${actor} AND other = ${other} AND action = ${action} AND version = ${version}::uuid
        RETURNING 1`);
      return gone.length > 0;
    },
    async wake() {
      await db.execute(sql`
        INSERT INTO app.graph_due (did)
        SELECT DISTINCT a.did
          FROM (SELECT CASE WHEN state = 'pending' OR action LIKE 'admit%' THEN actor ELSE other END AS did FROM app.access_ended
                 WHERE state <> 'conflict') a
         WHERE EXISTS (SELECT 1 FROM app.oauth_session o WHERE o.did = a.did)
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending e WHERE e.did = a.did)
        ON CONFLICT (did) DO NOTHING`);
    },
  };
}

/**
 * Until the transaction ends, nothing is recorded about `dids`, or erased of them, elsewhere. In one order, so two that
 * name the same two people never wait for each other.
 */
export function holdingAccounts(dids: readonly Did[]) {
  const ordered = [...new Set(dids)].sort();
  // Taken as the inner query hands them out, which is in order.
  return sql`
    SELECT pg_advisory_xact_lock(${LockNamespace.memberRows}::int4, hashtext(did))
      FROM (SELECT did FROM unnest(${sql.param(ordered)}::text[]) WITH ORDINALITY AS held (did, place) ORDER BY place OFFSET 0) AS held`;
}

/** What puts `person` on `lists` of `owner` and is not checked yet lets them in no more. */
async function outdated(tx: Db | Tx, owner: Did, person: Did, lists: readonly AdmittingList[]): Promise<void> {
  if (lists.length === 0) return;
  await tx.execute(sql`
    UPDATE app.access_ended SET state = 'stale'
     WHERE actor = ${owner} AND other = ${person} AND action = ANY(${sql.param(lists.map((list) => ADMIT[list]))}::text[])`);
}

/**
 * How things stand between two people: what they had ended by now, as `/ended` versions, whether either account is
 * erased or being erased, and the state of `note` about them, null when it is not there.
 */
async function standing(
  tx: Db | Tx,
  one: Did,
  other: Did,
  note?: { readonly action: string; readonly version: string },
): Promise<{ readonly since: string; readonly erased: boolean; readonly note: string | null }> {
  const dids = [one, other];
  const [row] = await tx.execute<{
    since: string;
    erased: boolean;
    note: string | null;
  }>(sql`
    SELECT
      (SELECT coalesce(string_agg(version::text, ' ' ORDER BY did), '') FROM app.page_narrowing
        WHERE did = ANY(${sql.param(dids)}::text[]) AND card = ${ENDED}) AS since,
      EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ANY(${sql.param(dids)}::text[])) AS erased,
      (SELECT state FROM app.access_ended WHERE actor = ${one} AND other = ${other}
          AND action = ${note?.action ?? null}::text AND version = ${note?.version ?? null}::uuid) AS note`);
  if (row === undefined) throw new Error("standing not read");
  return row;
}

const versionsIn = ({ since, erased }: { readonly since: string; readonly erased: boolean }): string =>
  erased ? `${since} erased` : since;

/** Whether the account of any of `dids` is erased, or being erased. */
export async function isErased(tx: Db | Tx, dids: readonly Did[]): Promise<boolean> {
  const [row] = await tx.execute<{
    erased: boolean;
  }>(sql`
    SELECT EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ANY(${sql.param(dids)}::text[])) AS erased`);
  return row?.erased !== false;
}

/** Gives the member who ended something a new version (`versions`), which their page's readers see too. */
async function versionChanged(tx: Db | Tx, did: Did): Promise<void> {
  await tx.execute(sql`
    INSERT INTO app.page_narrowing (did, card, level, state, due_at) VALUES (${did}, ${ENDED}, 'public', 'finished', now())
    ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid()`);
}

/**
 * Gives `did`'s page a new version, the one a change to fewer people leaves (page-narrowings.ts), so that an answer read
 * before now is read again. It says nothing of who or why. Someone who is no member has no page here.
 */
async function pageChanged(tx: Db | Tx, did: Did): Promise<void> {
  await tx.execute(sql`
    INSERT INTO app.page_narrowing (did, card, level, state, due_at)
    SELECT ${did}, ${REOPENED}, 'public', 'finished', now() WHERE EXISTS (SELECT 1 FROM app.member WHERE did = ${did})
    ON CONFLICT (did, card) DO UPDATE SET version = pg_catalog.gen_random_uuid()`);
}
