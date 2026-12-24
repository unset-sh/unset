// What is left to revoke of community grants whose member deleted their account or left the community, or that could
// not be saved (schema `group_grant_end`). A deletion moves them here as it starts, and leaving moves the one, so
// nothing finds one again to use, and neither waits for a community's server, nor for a grant that does not open: it
// moves as it is, sealed to the row it came from (`sealed_as`), since an end sealed anew by a process with a wrong key
// would never open. Only the pass that revokes them reads this (wiring/group-grant-ends.ts), and each goes within
// KEPT_MS, revoked or not. A member who is leaving is noted on their grant first (`leave_check_at`), so that the pass
// also finds one that could not be moved.
// Raw SQL: rows are claimed with SKIP LOCKED, and the clock and the locks are Postgres's own.
import { createDb, type Pool } from "@unset-sh/db";
import { type JweSealer, SealError } from "@unset-sh/seal";
import { sql } from "drizzle-orm";
import type { ErasureId } from "../../modules/account/contracts.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { grantOpener, type OpenedGrant } from "./group-grants.ts";
import type { JweRow } from "./jwe-row.ts";
import { sealedContext } from "./sealed-columns.ts";

const MINUTE_MS = 60_000;
/** The longest one is kept. */
export const KEPT_MS = 24 * 60 * MINUTE_MS;
/** From each try to the next. The last is within KEPT_MS; after it there is none. */
export const GAPS_MS = [15, 60, 120, 240, 480, 480].map((minutes) => minutes * MINUTE_MS);

/** Longer than leaving takes, each of its calls being cut off after ten seconds. */
const LEAVING_MS = 2 * MINUTE_MS;
/** From asking a host whether someone left to asking again. */
const ASK_AGAIN_MS = 15 * MINUTE_MS;

/** One to revoke now, or why it can't be yet. */
export type GrantEnd<E> = { readonly id: string } & OpenedGrant<E>;

/** The longest a host is asked whether someone left; then their grant is ended without its word. */
export const LEAVING_KEPT_MS = 7 * KEPT_MS;

/** Someone who is leaving a community and has a grant on it; `turn` names this look at it. */
export type Leaving = { readonly member: Did; readonly group: Did; readonly turn: string };

export type GroupGrantEnds<E> = {
  /**
   * Moves the member's grants here, in one transaction. Throws when `erasure` is not the one on record: they signed up
   * again, and what they have now is theirs.
   */
  retire(member: Did, erasure: ErasureId): Promise<void>;
  /** Moves the member's grant on `group` here, if they hold one. */
  retireOne(member: Did, group: Did): Promise<void>;
  /**
   * Notes on the member's grant on `group`, if they hold one, that they are leaving. Before the host is asked. Answers
   * what `stays` may take back: nothing while an earlier try to leave is still to be cleared up.
   */
  leaving(member: Did, group: Did): Promise<Leaving | undefined>;
  /**
   * Up to `limit` whose leaving must be over by `now`, though their grant did not move. Each is given again later;
   * `overdue` once they began to leave LEAVING_KEPT_MS ago.
   */
  takeLeaving(now: Date, limit: number): Promise<(Leaving & { readonly overdue: boolean })[]>;
  /** The member did not leave. Nothing changes when they have been leaving again since. */
  stays(leaving: Leaving): Promise<void>;
  /** Keeps a grant that no row holds, to be tried no sooner than `notBefore`. */
  add(grant: E, notBefore?: Date): Promise<void>;
  /**
   * Up to `limit` due at `now`, the longest due first. Each has its next try set as it is taken, so a process that stops
   * here, or another beside it, does not ask the same server again at once.
   */
  take(now: Date, limit: number): Promise<GrantEnd<E>[]>;
  /** Drops one that needs no other try. */
  drop(id: string): Promise<void>;
  /** Tries one no sooner than `at`. It is kept no longer for that. */
  notBefore(id: string, at: Date): Promise<void>;
  /** Drops all whose time is over by `by`: how many, and how many of those were never tried. */
  dropExpired(by: Date): Promise<{ readonly count: number; readonly untried: number }>;
  /** How many are kept past their time, which happens only while no pass runs. */
  overdue(): Promise<number>;
};

/** `keep` takes from a grant what revoking it needs; no more is stored. */
export function createGroupGrantEnds<V, E>({
  pool,
  sealer,
  log,
  keep,
}: {
  readonly pool: Pool;
  readonly sealer: JweSealer;
  readonly log: Logger;
  readonly keep: (grant: V) => E;
}): GroupGrantEnds<E> {
  const db = createDb(pool);
  const openGrant = grantOpener<V>(sealer, log);
  const context = (id: string) => sealedContext("app.group_grant_end.jwe", id);
  const open = async (id: string, jwe: string | null, sealedAs: string | null): Promise<OpenedGrant<E>> => {
    // Written by a release before `sign_in_jwe`, which can still read it.
    if (jwe === null) return { closed: "key_missing" };
    try {
      if (sealedAs === null) return { value: (await sealer.unsealJson(jwe, context(id))) as E };
      return { value: keep((await sealer.unsealJson(jwe, sealedContext("app.group_grant.jwe", sealedAs))) as V) };
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      const missing = error.code === "seal.unknown_kid";
      log.warn(missing ? "oauth.unseal_key_missing" : "oauth.unseal_failed", { kind: "group_grant_end" });
      return { closed: missing ? "key_missing" : "unreadable" };
    }
  };
  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
  const insert = async (on: Transaction | typeof db, grant: E, notBefore: Date | null = null) => {
    const id = crypto.randomUUID();
    await on.execute(sql`
      INSERT INTO app.group_grant_end (id, jwe, expires_at, next_at)
      VALUES (${id}::uuid, ${await sealer.sealJson(grant, context(id))}, now() + ${KEPT_MS} * interval '1 millisecond',
        greatest(now(), ${notBefore}::timestamptz))`);
  };
  const insertAsItIs = (tx: Transaction, jwe: string | null, key: string) =>
    tx.execute(sql`
      INSERT INTO app.group_grant_end (id, jwe, sealed_as, expires_at)
      VALUES (${crypto.randomUUID()}::uuid, ${jwe}, ${key}, now() + ${KEPT_MS} * interval '1 millisecond')`);
  type HeldRow = JweRow & { readonly key: string };
  const move = async (tx: Transaction, held: readonly HeldRow[]) => {
    for (const { key, ...row } of held) {
      const opened = await openGrant(key, row);
      if (opened !== undefined && "closed" in opened) await insertAsItIs(tx, row.jwe, key);
      else if (opened !== undefined) await insert(tx, keep(opened.value));
      await tx.execute(sql`DELETE FROM app.group_grant WHERE key = ${key}`);
    }
  };
  return {
    async retire(member, erasure) {
      await db.transaction(async (tx) => {
        const onRecord = await tx.execute(sql`
          SELECT 1 FROM app.erasure_pending WHERE did = ${member} AND since = ${erasure}::timestamptz FOR SHARE`);
        if (onRecord.length === 0) throw new Error("erasure: not on record");
        // A renewal on its way lands first, or finds no grant and has what it was given revoked by the library.
        const held = await tx.execute<HeldRow>(sql`
          SELECT key, sealed, jwe FROM app.group_grant WHERE member_did = ${member} ORDER BY key FOR UPDATE`);
        await move(tx, held);
      });
    },
    async retireOne(member, group) {
      await db.transaction(async (tx) => {
        const held = await tx.execute<HeldRow>(sql`
          SELECT key, sealed, jwe FROM app.group_grant
           WHERE member_did = ${member} AND group_did = ${group} FOR UPDATE`);
        await move(tx, held);
      });
    },
    async leaving(member, group) {
      // However often they try, the check is never later than the end of the first try's time.
      const [row] = await db.execute<{ turn: string; first: boolean }>(sql`
        UPDATE app.group_grant AS held
           SET leaving_since = coalesce(held.leaving_since, now()),
             leave_check_at = least(now() + ${LEAVING_MS} * interval '1 millisecond',
               held.leaving_since + ${LEAVING_KEPT_MS} * interval '1 millisecond')
          FROM (SELECT key, leaving_since FROM app.group_grant
                 WHERE member_did = ${member} AND group_did = ${group} FOR UPDATE) AS before
         WHERE held.key = before.key
        RETURNING held.leave_check_at::text AS turn, before.leaving_since IS NULL AS first`);
      return row?.first === true ? { member, group, turn: row.turn } : undefined;
    },
    async takeLeaving(now, limit) {
      const rows = await db.execute<{ member: Did; group: Did; turn: string; overdue: boolean }>(sql`
        WITH due AS MATERIALIZED (
          SELECT key FROM app.group_grant WHERE leave_check_at <= ${now}::timestamptz
           ORDER BY leave_check_at, key LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE app.group_grant AS held
           SET leave_check_at = ${now}::timestamptz + ${ASK_AGAIN_MS} * interval '1 millisecond'
          FROM due
         WHERE held.key = due.key
        RETURNING held.member_did AS member, held.group_did AS "group", held.leave_check_at::text AS turn,
          held.leaving_since <= ${now}::timestamptz - ${LEAVING_KEPT_MS} * interval '1 millisecond' AS overdue`);
      return [...rows];
    },
    async stays({ member, group, turn }) {
      await db.execute(sql`
        UPDATE app.group_grant SET leaving_since = NULL, leave_check_at = NULL
         WHERE member_did = ${member} AND group_did = ${group} AND leave_check_at = ${turn}::timestamptz`);
    },
    add: (grant, notBefore) => insert(db, grant, notBefore),
    async take(now, limit) {
      const rows = await db.execute<{ id: string; jwe: string | null; sealed_as: string | null }>(sql`
        WITH due AS MATERIALIZED (
          SELECT id FROM app.group_grant_end
           WHERE next_at <= ${now}::timestamptz AND expires_at > ${now}::timestamptz
           ORDER BY next_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE app.group_grant_end AS held
           SET attempts = held.attempts + 1,
             next_at = coalesce(
               ${now}::timestamptz + (${`{${GAPS_MS.join(",")}}`}::bigint[])[held.attempts + 1] * interval '1 millisecond',
               held.expires_at)
          FROM due
         WHERE held.id = due.id
        RETURNING held.id, held.jwe, held.sealed_as`);
      return Promise.all(rows.map(async ({ id, jwe, sealed_as }) => ({ id, ...(await open(id, jwe, sealed_as)) })));
    },
    async drop(id) {
      await db.execute(sql`DELETE FROM app.group_grant_end WHERE id = ${id}::uuid`);
    },
    async notBefore(id, at) {
      await db.execute(sql`
        UPDATE app.group_grant_end SET next_at = greatest(next_at, ${at}::timestamptz) WHERE id = ${id}::uuid`);
    },
    async dropExpired(by) {
      const [row] = await db.execute<{ count: number; untried: number }>(sql`
        WITH dropped AS (DELETE FROM app.group_grant_end WHERE expires_at <= ${by}::timestamptz RETURNING attempts)
        SELECT count(*)::int AS count, (count(*) FILTER (WHERE attempts = 0))::int AS untried FROM dropped`);
      return row ?? { count: 0, untried: 0 };
    },
    async overdue() {
      const [row] = await db.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM app.group_grant_end WHERE expires_at <= now()`);
      return row?.count ?? 0;
    },
  };
}
