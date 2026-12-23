// Grants a new sign-in took the place of. Each is written with that sign-in (oauth-stores.ts `setOver`) and deleted once
// its server has ended it, so a process that stops in between, or a server that is away, leaves the hourly cleanup
// something to go by. A value is sealed to its own row here, not to the row it came from.
import { asc, eq, sql } from "drizzle-orm";
import { compile, createDb, replacedGrant } from "@unset-sh/db";
import type { Sealer } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { failingAsStore, opened } from "./oauth-stores.ts";
import type { Pool } from "./pool.ts";
import { sealedContext } from "./sealed-columns.ts";

/** One replaced grant. `open` throws when its key is not in the ring. */
export type ReplacedGrant<V> = { readonly id: string; readonly did: Did; readonly open: () => V };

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
  readonly sealer: Sealer;
  readonly log: Logger;
}): ReplacedGrantStore<V> {
  const { pool, sealer, log } = options;
  const db = createDb(pool);
  type Row = { readonly id: string; readonly did: Did; readonly sealed: string };
  const columns = { id: replacedGrant.id, did: replacedGrant.did, sealed: replacedGrant.sealed };
  const grantOf = ({ id, did, sealed }: Row): ReplacedGrant<V> => ({
    id,
    did,
    open: () =>
      opened<V>(log, "session", () => sealer.unsealJson(sealed, sealedContext("app.replaced_grant.sealed", id))),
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
