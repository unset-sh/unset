// unset's grants on communities, one per group and member (schema `group_grant`): the token sets the OAuth library
// keeps for a group session, sealed to their row as oauth-stores.ts seals a member's. `forMember` gives the
// library the get/set/del store it wants (`SimpleStore` keyed by the token set's `sub`, here the group's DID), bound
// to the member who approved, so two members' grants on one group never meet.
import { and, desc, eq, gt, min, sql } from "drizzle-orm";
import { compile, createDb, groupGrant } from "@unset-sh/db";
import { SealError, type Sealer } from "@unset-sh/seal";
import type { Logger } from "../../shared/log/index.ts";
import type { SealedStore } from "./oauth-stores.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Pool } from "./pool.ts";
import { sealedContext } from "./sealed-columns.ts";

type BoundToKey = { readonly authMethod: { readonly method: string; readonly kid?: string } };

export type GroupGrantStores<V> = {
  /** The member's grants, keyed by group DID. */
  forMember(member: string): SealedStore<V>;
  /** The groups the member holds a grant on. */
  groupsOf(member: string): Promise<string[]>;
  /** Up to `limit` members who hold a grant on the group, by DID, past `after` when given. */
  holdersOf(group: string, limit: number, after?: string): Promise<string[]>;
  /** Up to `limit` groups any member holds a grant on, by their first grant, newest first. */
  newest(limit: number): Promise<string[]>;
};

export function createGroupGrantStores<V extends BoundToKey>(options: {
  readonly pool: Pool;
  readonly sealer: Sealer;
  readonly log: Logger;
}): GroupGrantStores<V> {
  const { pool, sealer, log } = options;
  const db = createDb(pool);
  const keyOf = (group: string, member: string) => `${group} ${member}`;
  const context = (key: string) => sealedContext("app.group_grant.sealed", key);

  const open = (sealed: string, key: string): V | undefined => {
    try {
      return sealer.unsealJson(sealed, context(key)) as V;
    } catch (error) {
      if (!(error instanceof SealError)) throw error;
      if (error.code === "seal.unknown_kid") {
        log.warn("oauth.unseal_key_missing", { kind: "group_grant" });
        throw new StoreError("store.unavailable", { cause: error });
      }
      log.warn("oauth.unseal_failed", { kind: "group_grant" });
      return undefined;
    }
  };

  return {
    forMember: (member) => ({
      async get(group) {
        const key = keyOf(group, member);
        const rows = await compile<{ sealed: string }[]>(
          pool,
          db.select({ sealed: groupGrant.sealed }).from(groupGrant).where(eq(groupGrant.key, key)),
        );
        const sealed = rows[0]?.sealed;
        if (sealed === undefined) return undefined;
        const value = open(sealed, key);
        if (value === undefined)
          await compile(pool, db.delete(groupGrant).where(and(eq(groupGrant.key, key), eq(groupGrant.sealed, sealed))));
        return value;
      },
      async set(group, value) {
        const key = keyOf(group, member);
        const sealed = sealer.sealJson(value, context(key));
        await compile(
          pool,
          db
            .insert(groupGrant)
            .values({
              key,
              groupDid: group,
              memberDid: member,
              sealed,
              clientKid: value.authMethod.kid ?? "",
              updatedAt: sql`now()`,
            })
            .onConflictDoUpdate({
              target: groupGrant.key,
              set: {
                sealed: sql`excluded.sealed`,
                clientKid: sql`excluded.client_kid`,
                updatedAt: sql`excluded.updated_at`,
              },
            }),
        );
      },
      async del(group) {
        await compile(pool, db.delete(groupGrant).where(eq(groupGrant.key, keyOf(group, member))));
      },
    }),
    async groupsOf(member) {
      const rows = await compile<{ group_did: string }[]>(
        pool,
        db.select({ groupDid: groupGrant.groupDid }).from(groupGrant).where(eq(groupGrant.memberDid, member)),
      );
      return rows.map((row) => row.group_did);
    },
    async holdersOf(group, limit, after) {
      const rows = await compile<{ member_did: string }[]>(
        pool,
        db
          .select({ memberDid: groupGrant.memberDid })
          .from(groupGrant)
          .where(
            after === undefined
              ? eq(groupGrant.groupDid, group)
              : and(eq(groupGrant.groupDid, group), gt(groupGrant.memberDid, after)),
          )
          .orderBy(groupGrant.memberDid)
          .limit(limit),
      );
      return rows.map((row) => row.member_did);
    },
    async newest(limit) {
      const rows = await compile<{ group_did: string }[]>(
        pool,
        db
          .select({ groupDid: groupGrant.groupDid })
          .from(groupGrant)
          .groupBy(groupGrant.groupDid)
          .orderBy(desc(min(groupGrant.updatedAt)), groupGrant.groupDid)
          .limit(limit),
      );
      return rows.map((row) => row.group_did);
    },
  };
}
