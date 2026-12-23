// The AppView index as the indexer writes it, in Postgres (schema appview, apps/api migration appview), as role `indexer`, on Bun.sql: tagged templates
// bind every value. Tap delivers at least once and in order per repo, and several indexers may share one channel, so
// each write is idempotent and a revision older than the stored one changes nothing (TIDs sort as strings). A record of
// a DID whose unset.sh account was erased (app.erased_member) is not stored, and an account its host deleted loses its
// records. An event that says an inactive account is active only has its PDS asked (account-checks.ts), which lifts it.
// shortcut: a delete leaves no tombstone, so an older create replayed after it would bring the record back; Tap sends a
// repo's next event only after the last one is acked, so that needs a redelivery out of order. Keep the deleted rev
// before the indexer reads any feed that does not wait for acks (Jetstream, a firehose replay).
import type { SQL } from "bun";
import type { TapEvent } from "../tap/event.ts";

const MAIN_PAGE = { collection: "sh.unset.actor.page", rkey: "self" };

async function writeRecord(sql: SQL, event: Extract<TapEvent, { type: "record" }>): Promise<boolean> {
  const { did, collection, rkey, rev, write } = event;
  const result: { count: number } =
    write.action === "delete"
      ? await sql`
          DELETE FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey} AND rev <= ${rev}`
      : await sql`
          INSERT INTO appview.record (did, collection, rkey, cid, rev, value, indexed_at)
          SELECT ${did}, ${collection}, ${rkey}, ${write.cid}, ${rev}, ${write.value}::jsonb, now()
          WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
          ON CONFLICT (did, collection, rkey) DO UPDATE
            SET cid = EXCLUDED.cid, rev = EXCLUDED.rev, value = EXCLUDED.value, indexed_at = now()
            WHERE appview.record.rev <= EXCLUDED.rev`;
  return result.count > 0;
}

export function createIndexWriter(pool: SQL) {
  return {
    async apply(event: TapEvent): Promise<void> {
      if (event.type === "identity") {
        await pool.begin(async (tx) => {
          await tx`
            INSERT INTO appview.account AS a (did, handle, active, status, updated_at)
            SELECT ${event.did}, ${event.handle}, ${event.active}, ${event.status}, now()
             WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${event.did})
            ON CONFLICT (did) DO UPDATE
              SET handle = EXCLUDED.handle, updated_at = now(), check_attempts = 0,
                active = a.active AND EXCLUDED.active,
                status = CASE WHEN EXCLUDED.active AND NOT a.active THEN a.status ELSE EXCLUDED.status END,
                check_due_at = CASE WHEN EXCLUDED.active AND NOT a.active THEN now() END`;
          if (event.status === "deleted") await tx`DELETE FROM appview.record WHERE did = ${event.did}`;
        });
        return;
      }
      const { did, collection, rkey, write } = event;
      if (collection !== MAIN_PAGE.collection || rkey !== MAIN_PAGE.rkey) {
        await writeRecord(pool, event);
        return;
      }
      await pool.begin(async (tx) => {
        const [prior] = (await tx`
          SELECT value->'visibility' AS visibility FROM appview.record
          WHERE did = ${did} AND collection = ${collection} AND rkey = ${rkey}
          FOR UPDATE`) as { visibility: unknown }[];
        const changed = await writeRecord(tx, event);
        const next = write.action === "delete" ? undefined : (write.value as { visibility?: unknown }).visibility;
        if (changed && (prior === undefined || !Bun.deepEquals(prior.visibility ?? undefined, next)))
          await tx`
            INSERT INTO appview.page_change (did) VALUES (${did})
            ON CONFLICT (did) DO UPDATE SET due_at = now(), attempts = 0, version = pg_catalog.gen_random_uuid()`;
      });
    },
  };
}
