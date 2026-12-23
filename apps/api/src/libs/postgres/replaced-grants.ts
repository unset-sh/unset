// Grants a new sign-in took the place of. Each is written with that sign-in (oauth-stores.ts `setOver`) and deleted once
// its server has ended it, so a process that stops in between, or a server that is away, leaves the hourly cleanup
// something to go by. A value is sealed to its member and its own row here, not to the row it came from.
import { asc, eq, sql } from "drizzle-orm";
import { compile, createDb, replacedGrant } from "@unset-sh/db";
import type { JweSealer } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { createJweRows } from "./jwe-row.ts";
import { failingAsStore } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { ownedKey } from "./sealed-columns.ts";

/** One replaced grant. `open` rejects when its key is not in the ring. */
export type ReplacedGrant<V> = { readonly id: string; readonly did: Did; readonly open: () => Promise<V> };

export type ReplacedGrantStore<V> = {
  /** Every grant of `did` that is still to end. */
  of(did: Did): Promise<readonly ReplacedGrant<V>[]>;
  /** At most `limit` grants replaced over a minute ago, the oldest first: younger ones are their own sign-in's to end. */
  due(limit: number): Promise<readonly ReplacedGrant<V>[]>;
  ended(id: string): Promise<void>;
  /** Forgets the grants no server would end within `days`, and answers for how many. */
  giveUp(days: number): Promise<number>;
};

export function createReplacedGrantStore<V>(options: {
  readonly pool: Pool;
  readonly sealer: JweSealer;
  readonly log: Logger;
}): ReplacedGrantStore<V> {
  const { pool, sealer, log } = options;
  const db = createDb(pool);
  const values = createJweRows<V>({ kind: "replaced", sealer, log });
  type Row = { readonly id: string; readonly did: Did; readonly jwe: string };
  const columns = {
    id: replacedGrant.id,
    did: replacedGrant.did,
    jwe: replacedGrant.jwe,
  };
  const grantOf = (row: Row): ReplacedGrant<V> => ({
    id: row.id,
    did: row.did,
    open: () => values.openJwe(ownedKey(row.did, row.id), row.jwe),
  });
  return failingAsStore({
    async of(did) {
      const rows = await compile<Row[]>(pool, db.select(columns).from(replacedGrant).where(eq(replacedGrant.did, did)));
      return rows.map(grantOf);
    },
    async due(limit) {
      const rows = await compile<Row[]>(
        pool,
        db
          .select(columns)
          .from(replacedGrant)
          .where(sql`${replacedGrant.replacedAt} < now() - interval '1 minute'`)
          .orderBy(asc(replacedGrant.replacedAt))
          .limit(limit),
      );
      return rows.map(grantOf);
    },
    async ended(id) {
      await compile(pool, db.delete(replacedGrant).where(eq(replacedGrant.id, id)));
    },
    async giveUp(days) {
      const gone = await compile<{ count: number }>(
        pool,
        db.delete(replacedGrant).where(sql`${replacedGrant.replacedAt} < now() - make_interval(days => ${days}::int)`),
      );
      return gone.count;
    },
  } satisfies ReplacedGrantStore<V>);
}
