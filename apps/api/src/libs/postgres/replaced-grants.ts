// Grants out of use, each until its server has ended it: a new sign-in took its place, or its last browser signed out.
// Each is written in the statement that takes it out of use (oauth-stores.ts `setOver`, `retire`), so a process that stops
// in between, or a server that is away, leaves the hourly cleanup something to go by. A value is sealed to its member and
// its own row here, not to the row it came from. One that did not open is kept as it was, sealed to that row, and may
// open later: with the key ring corrected, or in a copy that has the key.
// A grant is asked for until KEPT_DAYS are over and never after. It is deleted by the first hourly pass from then on.
import { and, asc, count, desc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { compile, createDb, replacedGrant } from "@unset-sh/db";
import type { JweSealer } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import { createJweRows } from "./jwe-row.ts";
import { failingAsStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { ownedKey } from "./sealed-columns.ts";

const KEPT_DAYS = 7;

/** One replaced grant. `open` rejects when it does not open. */
export type ReplacedGrant<V> = { readonly id: string; readonly did: Did; readonly open: () => Promise<V> };

export type ReplacedGrantStore<V> = {
  /** The grants of `did` that are still to end and within their time, the newest first: all, or at most `limit`. */
  of(did: Did, limit?: number): Promise<readonly ReplacedGrant<V>[]>;
  /**
   * At most `limit` grants to end now, within their time and out of use for over a minute: younger ones are their own
   * sign-in's or sign-out's to end. They are shared out: one for each server, then a second for each, and at one server
   * likewise for each account, so none with many here keeps the others from their turn. The server and the grant longest
   * without a try come first, and each counts as tried from here on.
   */
  due(limit: number): Promise<readonly ReplacedGrant<V>[]>;
  ended(id: string): Promise<void>;
  /** Deletes the grants whose time is over, and answers for how many. */
  giveUp(): Promise<number>;
  /** How many wait here that did not open. */
  unopened(): Promise<number>;
};

export function createReplacedGrantStore<V>(options: {
  readonly pool: Pool;
  readonly sealer: JweSealer;
  readonly log: Logger;
}): ReplacedGrantStore<V> {
  const { pool, sealer, log } = options;
  const db = createDb(pool);
  const values = createJweRows<V>({ kind: "replaced", sealer, log });
  const asStored = createJweRows<V>({ kind: "session", sealer, log });
  type Row = {
    readonly id: string;
    readonly did: Did;
    readonly jwe: string | null;
    readonly stored_jwe: string | null;
  };
  const columns = {
    id: replacedGrant.id,
    did: replacedGrant.did,
    jwe: replacedGrant.jwe,
    stored_jwe: replacedGrant.storedJwe,
  };
  const over = sql`now() - make_interval(days => ${KEPT_DAYS}::int)`;
  const inTime = sql`${replacedGrant.replacedAt} > ${over}`;
  const grantOf = ({ id, did, jwe, stored_jwe }: Row): ReplacedGrant<V> => ({
    id,
    did,
    async open() {
      if (jwe !== null && stored_jwe === null) return values.openJwe(ownedKey(did, id), jwe);
      if (jwe === null && stored_jwe !== null) return asStored.openJwe(did, stored_jwe);
      // `replaced_grant_one_value` lets no such row in. Which value counts would be a guess, so none does.
      throw new StoreError("store.unavailable");
    },
  });
  return failingAsStore({
    async of(did, limit) {
      const mine = db
        .select(columns)
        .from(replacedGrant)
        .where(and(eq(replacedGrant.did, did), inTime))
        .orderBy(desc(replacedGrant.replacedAt), asc(replacedGrant.id));
      return (await compile<Row[]>(pool, limit === undefined ? mine : mine.limit(limit))).map(grantOf);
    },
    async due(limit) {
      const waiting = and(sql`${replacedGrant.replacedAt} < now() - interval '1 minute'`, inTime);
      const since = sql`greatest(${replacedGrant.triedAt}, ${replacedGrant.replacedAt})`;
      // One that did not open names no server, and counts for its account alone.
      const server = sql<string>`coalesce(${replacedGrant.server}, ${replacedGrant.did})`;
      const byAccount = db.$with("by_account").as(
        db
          .select({
            id: replacedGrant.id,
            server: server.as("server"),
            since: sql`${since}`.as("since"),
            serverTried: sql`max(${replacedGrant.triedAt}) OVER (PARTITION BY ${server})`.as("server_tried"),
            turn: sql`row_number() OVER (PARTITION BY ${server}, ${replacedGrant.did} ORDER BY ${since}, ${replacedGrant.id})`.as(
              "turn",
            ),
          })
          .from(replacedGrant)
          .where(waiting),
      );
      const { turn, since: waits, id, serverTried } = byAccount;
      const shares = db.$with("shares").as(
        db
          .select({ id })
          .from(byAccount)
          .orderBy(
            sql`row_number() OVER (PARTITION BY ${byAccount.server} ORDER BY ${turn}, ${waits}, ${id})`,
            sql`${serverTried} NULLS FIRST`,
            waits,
            id,
          )
          .limit(limit),
      );
      // Locked apart from the choice, which window functions rule out. A row another pass is trying is left to it.
      const next = db.$with("next").as(
        db
          .select({ id: replacedGrant.id })
          .from(replacedGrant)
          .where(and(sql`${replacedGrant.id} IN (SELECT id FROM ${shares})`, waiting))
          .for("update", { skipLocked: true }),
      );
      const rows = await compile<Row[]>(
        pool,
        db
          .with(byAccount, shares, next)
          .update(replacedGrant)
          .set({ triedAt: sql`now()` })
          .where(sql`${replacedGrant.id} IN (SELECT id FROM ${next})`)
          .returning(columns),
      );
      return rows.map(grantOf);
    },
    async ended(id) {
      await compile(pool, db.delete(replacedGrant).where(eq(replacedGrant.id, id)));
    },
    async giveUp() {
      const gone = await compile<{ count: number }>(
        pool,
        db.delete(replacedGrant).where(lte(replacedGrant.replacedAt, over)),
      );
      return gone.count;
    },
    async unopened() {
      const [row] = await compile<{ count: number }[]>(
        pool,
        db
          .select({ count: sql<number>`${count()}::int`.as("count") })
          .from(replacedGrant)
          .where(isNotNull(replacedGrant.storedJwe)),
      );
      return row?.count ?? 0;
    },
  } satisfies ReplacedGrantStore<V>);
}
