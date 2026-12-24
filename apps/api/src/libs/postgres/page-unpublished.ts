// The pages whose audiences are owed a publication (modules/page/copies.ts), in app.page_unpublished as `backend`.
// Raw SQL where an insert depends on another table.
import { createDb } from "@unset-sh/db";
import { and, eq, sql } from "drizzle-orm";
import { askerOf } from "../../shared/identity/index.ts";
import { pageUnpublished } from "@unset-sh/db/schema";
import type { Unpublished } from "../../modules/page/copies.ts";
import type { Pool } from "./pool.ts";

/** Longer than a save takes, so one still under way ends its own row. */
const SAVING = "1 minute";
/** `since` of a row that waits for the member's next sign-in: no look finds it old enough. A new change moves it. */
const WAITING = sql.raw("'infinity'::timestamptz");

export function createPageUnpublished(pool: Pool): Unpublished & {
  /** Queues each page whose publication a save left behind, unless it is queued already. */
  wake(): Promise<void>;
} {
  const db = createDb(pool);
  return {
    // Refused, and so is the change it is for, once the member's erasure has begun.
    async expect(did) {
      const [row] = await db.execute<{ version: string }>(sql`
        INSERT INTO app.page_unpublished (did)
        SELECT ${did}::text
         WHERE app.hold_account(${did}, ${askerOf(did)?.userId ?? null}::uuid) = 'here'
        ON CONFLICT (did) DO UPDATE SET version = pg_catalog.gen_random_uuid(), since = now()
        RETURNING version`);
      if (row === undefined) throw new Error("page publication not recorded");
      return row.version;
    },
    async owed(did) {
      const [row] = await db
        .select({
          version: pageUnpublished.version,
          waits: sql<boolean>`${pageUnpublished.since} = ${WAITING}`,
          unfit: pageUnpublished.unfit,
          unread: pageUnpublished.unread,
        })
        .from(pageUnpublished)
        .where(eq(pageUnpublished.did, did));
      return row ?? null;
    },
    async wait(did, version) {
      await db
        .update(pageUnpublished)
        .set({ since: sql`${WAITING}` })
        .where(and(eq(pageUnpublished.did, did), eq(pageUnpublished.version, version)));
    },
    async found(did, { unfit, unread }) {
      await db
        .update(pageUnpublished)
        .set({ unfit: [...unfit], unread: [...unread] })
        .where(eq(pageUnpublished.did, did));
    },
    async clear(did, version) {
      await db.delete(pageUnpublished).where(and(eq(pageUnpublished.did, did), eq(pageUnpublished.version, version)));
    },
    async forget(did) {
      await db.delete(pageUnpublished).where(eq(pageUnpublished.did, did));
    },
    async wake() {
      await db.execute(sql`
        INSERT INTO appview.page_change (did)
        SELECT did FROM app.page_unpublished WHERE since < now() - ${SAVING}::interval
        ON CONFLICT (did) DO NOTHING`);
    },
  };
}
