// unset's grants on communities, one per group and member (schema `group_grant`): the token sets the OAuth library
// keeps for a group session, sealed to their row as oauth-stores.ts seals a member's. `forMember` gives the
// library the get/set/del store it wants (`SimpleStore` keyed by the token set's `sub`, here the group's DID), bound
// to the member who approved, so two members' grants on one group never meet.
import { and, desc, eq, gt, inArray, min, sql } from "drizzle-orm";
import { compile, createDb, groupGrant } from "@unset-sh/db";
import type { JweSealer } from "@unset-sh/seal";
import type { Logger } from "../../shared/log/index.ts";
import { failingAsStore, keepTrying, type SealedStore } from "./oauth-stores.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";
import { createJweRows, isMarked, type JweRow } from "./jwe-row.ts";

type BoundToKey = { readonly authMethod: { readonly method: string; readonly kid?: string } };

/** How long a founding's grant is offered to a Postgres that fails; the community already exists by then. */
const SAVE_MS = 4_000;

/** A `SealedStore` whose `set` tries again until `until`, on `performance.now()`'s clock (default: SAVE_MS from now). */
export type GroupGrantStore<V> = Omit<SealedStore<V>, "set"> & {
  set(group: string, value: V, until?: number): Promise<void>;
};

export type GroupGrantStores<V> = {
  /**
   * The member's grants, keyed by group DID, for one piece of work. After a `get`, `set` is a renewal, and both it and
   * `del` touch only the grant that was read. Without one, `set` saves a new community's grant, unless another is stored
   * or the member's account is being deleted. A `set` that may not store throws `store.superseded`.
   */
  forMember(member: string): GroupGrantStore<V>;
  /**
   * The member's grants as `erasure` (modules/account/erasure.ts) finds them, for revoking them: its store hands out and
   * deletes only those. One an earlier release stored is left out: it cannot be read to be revoked, and goes with the
   * member's other rows. Throws when that erasure is not the one on record.
   */
  toEnd(member: string, erasure: string): Promise<{ groups: readonly string[]; store: GroupGrantStore<V> }>;
  /** Up to `limit` members who hold a grant on the group, by DID, past `after` when given. */
  holdersOf(group: string, limit: number, after?: string): Promise<string[]>;
  /** Up to `limit` groups any member holds a grant on, by their first grant, newest first. */
  newest(limit: number): Promise<string[]>;
};

export function createGroupGrantStores<V extends BoundToKey>(options: {
  readonly pool: Pool;
  readonly sealer: JweSealer;
  readonly log: Logger;
}): GroupGrantStores<V> {
  const { pool, sealer, log } = options;
  const db = createDb(pool);
  const keyOf = (group: string, member: string) => `${group} ${member}`;
  const stored = createJweRows<V>({ kind: "group_grant", sealer, log });

  /**
   * `known` holds the marks (jwe-row.ts) each group's grant was last read as here and written as since: no two are alike.
   * `fixed`: it was given, and another grant than those is not handed out.
   */
  const storeOf = (member: string, known: Map<string, readonly string[]>, fixed: boolean): GroupGrantStore<V> =>
    failingAsStore({
      async get(group) {
        const key = keyOf(group, member);
        const [row] = await compile<JweRow[]>(
          pool,
          db.select({ sealed: groupGrant.sealed, jwe: groupGrant.jwe }).from(groupGrant).where(eq(groupGrant.key, key)),
        );
        if (row === undefined) return undefined;
        if (fixed && known.get(group)?.includes(row.sealed) !== true) throw new StoreError("store.superseded");
        const value = await stored.open(key, row);
        known.set(group, [row.sealed]);
        return value;
      },
      async set(group, value, until = performance.now() + SAVE_MS) {
        const key = keyOf(group, member);
        const { sealed, jwe } = await stored.seal(key, value);
        const clientKid = value.authMethod.kid ?? "";
        const replaces = known.get(group);
        // Before the first try: one may land although its answer was lost, and then counts as stored.
        known.set(group, [...(replaces ?? []), sealed]);
        const send = (): PromiseLike<{ count: number }> & { cancel(): unknown } =>
          replaces === undefined
            ? pool`
                  INSERT INTO app.group_grant (key, group_did, member_did, sealed, jwe, client_kid, updated_at)
                  SELECT ${key}, ${group}, ${member}, ${sealed}, ${jwe}, ${clientKid}, now()
                   WHERE NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${member})
                  ON CONFLICT (key) DO UPDATE SET updated_at = excluded.updated_at
                   WHERE group_grant.sealed = excluded.sealed`
            : compile<{ count: number }>(
                pool,
                db
                  .update(groupGrant)
                  .set({ sealed, jwe, clientKid, updatedAt: sql`now()` })
                  .where(and(eq(groupGrant.key, key), inArray(groupGrant.sealed, [...replaces, sealed]))),
              );
        const landed = await keepTrying(until, (signal) => untilAbort(send(), signal));
        if (landed.count === 0) throw new StoreError("store.superseded");
      },
      async del(group) {
        const only = known.get(group) ?? (fixed ? [] : undefined);
        const row = eq(groupGrant.key, keyOf(group, member));
        await compile(
          pool,
          db.delete(groupGrant).where(only === undefined ? row : and(row, inArray(groupGrant.sealed, [...only]))),
        );
      },
    });

  return {
    forMember: (member) => storeOf(member, new Map(), false),
    async toEnd(member, erasure) {
      const rows = (await pool`
        SELECT held.group_did AS "group", held.sealed
          FROM app.erasure_pending AS erasure LEFT JOIN app.group_grant AS held ON held.member_did = erasure.did
         WHERE erasure.did = ${member} AND erasure.since = ${erasure}::timestamptz`) as {
        group: string | null;
        sealed: string;
      }[];
      if (rows.length === 0) throw new Error("erasure: not on record");
      const known = new Map(
        rows.flatMap(({ group, sealed }) => (group === null || !isMarked(sealed) ? [] : [[group, [sealed]] as const])),
      );
      return { groups: [...known.keys()], store: storeOf(member, known, true) };
    },
    async holdersOf(group, limit, after) {
      const rows = await db
        .select({ memberDid: groupGrant.memberDid })
        .from(groupGrant)
        .where(
          after === undefined
            ? eq(groupGrant.groupDid, group)
            : and(eq(groupGrant.groupDid, group), gt(groupGrant.memberDid, after)),
        )
        .orderBy(groupGrant.memberDid)
        .limit(limit);
      return rows.map((row) => row.memberDid);
    },
    async newest(limit) {
      const rows = await db
        .select({ groupDid: groupGrant.groupDid })
        .from(groupGrant)
        .groupBy(groupGrant.groupDid)
        .orderBy(desc(min(groupGrant.updatedAt)), groupGrant.groupDid)
        .limit(limit);
      return rows.map((row) => row.groupDid);
    },
  };
}
