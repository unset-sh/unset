// The index in Postgres (schema appview, apps/api migration appview), as role `indexer`, on Bun.sql: tagged templates
// bind every value. Tap delivers at least once and in order per repo, and several indexers may share one channel, so
// each write is idempotent and a revision older than the stored one changes nothing (TIDs sort as strings).
// shortcut: a delete leaves no tombstone, so an older create replayed after it would bring the record back; Tap sends a
// repo's next event only after the last one is acked, so that needs a redelivery out of order. Keep the deleted rev
// before the indexer reads any feed that does not wait for acks (Jetstream, a firehose replay).
import type { SQL } from "bun";
import type { TapEvent } from "./event.ts";

export function createStore(pool: SQL) {
  return {
    async apply(event: TapEvent): Promise<void> {
      if (event.type === "identity") {
        await pool`
          INSERT INTO appview.account (did, handle, active, status, updated_at)
          VALUES (${event.did}, ${event.handle}, ${event.active}, ${event.status}, now())
          ON CONFLICT (did) DO UPDATE
            SET handle = EXCLUDED.handle, active = EXCLUDED.active, status = EXCLUDED.status, updated_at = now()`;
        return;
      }
      const { did, collection, rkey, rev, write } = event;
      if (write.action === "delete") {
        await pool`
          DELETE FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey} AND rev <= ${rev}`;
        return;
      }
      await pool`
        INSERT INTO appview.record (did, collection, rkey, cid, rev, value, indexed_at)
        VALUES (${did}, ${collection}, ${rkey}, ${write.cid}, ${rev}, ${write.value}::jsonb, now())
        ON CONFLICT (did, collection, rkey) DO UPDATE
          SET cid = EXCLUDED.cid, rev = EXCLUDED.rev, value = EXCLUDED.value, indexed_at = now()
          WHERE appview.record.rev <= EXCLUDED.rev`;
    },
  };
}

export type Store = ReturnType<typeof createStore>;
