// What is left to revoke of community grants whose member deleted their account (schema `group_grant_end`). The
// deletion moves them here as it starts, so nothing finds one again to use, and it waits for no community's server. Only
// the pass that revokes them reads this (wiring/group-grant-ends.ts), and each goes within KEPT_MS, revoked or not.
// Raw SQL: rows are claimed with SKIP LOCKED, and the clock and the locks are Postgres's own.
import { createDb, type Pool } from "@unset-sh/db";
import { type JweSealer, SealError } from "@unset-sh/seal";
import { sql } from "drizzle-orm";
import type { ErasureId } from "../../modules/account/contracts.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { grantOpener } from "./group-grants.ts";
import { sealedContext } from "./sealed-columns.ts";

const MINUTE_MS = 60_000;
/** The longest one is kept. */
export const KEPT_MS = 24 * 60 * MINUTE_MS;
/** From each try to the next. The last is within KEPT_MS; after it there is none. */
export const GAPS_MS = [15, 60, 120, 240, 480, 480].map((minutes) => minutes * MINUTE_MS);

/**
 * One to revoke now, or why it can't be: `unreadable`, its seal does not open and never will; `key_missing`, it is under
 * a key this process does not have, which another copy may.
 */
export type GrantEnd<E> = { readonly id: string } & (
  { readonly value: E } | { readonly closed: "unreadable" | "key_missing" }
);

export type GroupGrantEnds<E> = {
  /**
   * Moves the member's grants here, in one transaction. Throws when `erasure` is not the one on record: they signed up
   * again, and what they have now is theirs.
   */
  retire(member: Did, erasure: ErasureId): Promise<void>;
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
  const open = async (id: string, jwe: string | null): Promise<GrantEnd<E>> => {
    // Written by a release before `sign_in_jwe`, which can still read it.
    if (jwe === null) return { id, closed: "key_missing" };
    try {
      return { id, value: (await sealer.unsealJson(jwe, context(id))) as E };
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      return { id, closed: error.code === "seal.unknown_kid" ? "key_missing" : "unreadable" };
    }
  };
  return {
    async retire(member, erasure) {
      await db.transaction(async (tx) => {
        const onRecord = await tx.execute(sql`
          SELECT 1 FROM app.erasure_pending WHERE did = ${member} AND since = ${erasure}::timestamptz FOR SHARE`);
        if (onRecord.length === 0) throw new Error("erasure: not on record");
        // A renewal on its way lands first, or finds no grant and has what it was given revoked by the library.
        const held = await tx.execute<{ key: string; sealed: string; jwe: string | null }>(sql`
          SELECT key, sealed, jwe FROM app.group_grant WHERE member_did = ${member} ORDER BY key FOR UPDATE`);
        for (const { key, ...row } of held) {
          const grant = await openGrant(key, row);
          if (grant !== undefined) {
            const id = crypto.randomUUID();
            await tx.execute(sql`
              INSERT INTO app.group_grant_end (id, jwe, expires_at)
              VALUES (${id}::uuid, ${await sealer.sealJson(keep(grant), context(id))},
                      now() + ${KEPT_MS} * interval '1 millisecond')`);
          }
          await tx.execute(sql`DELETE FROM app.group_grant WHERE key = ${key}`);
        }
      });
    },
    async take(now, limit) {
      const rows = await db.execute<{ id: string; jwe: string | null }>(sql`
        UPDATE app.group_grant_end AS held
           SET attempts = held.attempts + 1,
             next_at = coalesce(
               ${now}::timestamptz + (${`{${GAPS_MS.join(",")}}`}::bigint[])[held.attempts + 1] * interval '1 millisecond',
               held.expires_at)
          FROM (SELECT id FROM app.group_grant_end
                 WHERE next_at <= ${now}::timestamptz AND expires_at > ${now}::timestamptz
                 ORDER BY next_at, id LIMIT ${limit}
                 FOR UPDATE SKIP LOCKED) AS due
         WHERE held.id = due.id
        RETURNING held.id, held.jwe`);
      return Promise.all(rows.map(({ id, jwe }) => open(id, jwe)));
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
