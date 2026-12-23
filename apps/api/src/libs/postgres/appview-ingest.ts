// The AppView index as the indexer writes it, in Postgres (schema appview), as role `indexer`. Tap delivers at least
// once and in order per repo, and several indexers may share one channel, so each write is idempotent and a revision
// older than the stored one changes nothing (TIDs sort as strings). A record of a DID whose unset.sh account was
// erased (app.erased_member) is not stored, and an account its host deleted loses its records. An event that says an
// inactive account is active only has its PDS asked (account-checks.ts), which lifts it.
// shortcut: a delete leaves no tombstone, so an older create replayed after it would bring the record back; Tap sends a
// repo's next event only after the last one is acked, so that needs a redelivery out of order. Keep the deleted rev
// before the indexer reads any feed that does not wait for acks (Jetstream, a firehose replay).
// Raw SQL where a write depends on another table or on the row it replaces, and for the row lock.
import { createDb, type Db, type Pool, type Tx } from "@unset-sh/db";
import { appviewPageChange, appviewRecord } from "@unset-sh/db/schema";
import { eq, sql } from "drizzle-orm";
import type { TapEvent } from "../tap/event.ts";

const MAIN_PAGE = { collection: "sh.unset.actor.page", rkey: "self" };

async function writeRecord(db: Db | Tx, event: Extract<TapEvent, { type: "record" }>): Promise<boolean> {
  const { did, collection, rkey, rev, write } = event;
  const written =
    write.action === "delete"
      ? await db.execute(sql`
          DELETE FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey} AND rev <= ${rev} RETURNING 1`)
      : await db.execute(sql`
          INSERT INTO appview.record (did, collection, rkey, cid, rev, value, indexed_at)
          SELECT ${did}, ${collection}, ${rkey}, ${write.cid}, ${rev}, ${sql.param(write.value)}::jsonb, now()
          WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
          ON CONFLICT (did, collection, rkey) DO UPDATE
            SET cid = EXCLUDED.cid, rev = EXCLUDED.rev, value = EXCLUDED.value, indexed_at = now()
            WHERE appview.record.rev <= EXCLUDED.rev
          RETURNING 1`);
  return written.length > 0;
}

export function createIndexWriter(pool: Pool) {
  const db = createDb(pool);
  return {
    async apply(event: TapEvent): Promise<void> {
      if (event.type === "identity") {
        await db.transaction(async (tx) => {
          await tx.execute(sql`
            INSERT INTO appview.account AS a (did, handle, active, status, updated_at)
            SELECT ${event.did}, ${event.handle}, ${event.active}, ${event.status}, now()
             WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${event.did})
            ON CONFLICT (did) DO UPDATE
              SET handle = EXCLUDED.handle, updated_at = now(), check_attempts = 0,
                active = a.active AND EXCLUDED.active,
                status = CASE WHEN EXCLUDED.active AND NOT a.active THEN a.status ELSE EXCLUDED.status END,
                check_due_at = CASE WHEN EXCLUDED.active AND NOT a.active THEN now() END`);
          if (event.status === "deleted") await tx.delete(appviewRecord).where(eq(appviewRecord.did, event.did));
        });
        return;
      }
      const { did, collection, rkey, write } = event;
      if (collection !== MAIN_PAGE.collection || rkey !== MAIN_PAGE.rkey) {
        await writeRecord(db, event);
        return;
      }
      await db.transaction(async (tx) => {
        const [prior] = await tx.execute<{ visibility: unknown }>(sql`
          SELECT value->'visibility' AS visibility FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey}
          FOR UPDATE`);
        const changed = await writeRecord(tx, event);
        const next = write.action === "delete" ? undefined : (write.value as { visibility?: unknown }).visibility;
        if (changed && (prior === undefined || !Bun.deepEquals(prior.visibility ?? undefined, next)))
          await tx
            .insert(appviewPageChange)
            .values({ did })
            .onConflictDoUpdate({
              target: appviewPageChange.did,
              set: { dueAt: sql`now()`, attempts: 0, version: sql`pg_catalog.gen_random_uuid()` },
            });
      });
    },
  };
}
