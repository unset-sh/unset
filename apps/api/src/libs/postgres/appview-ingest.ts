// The AppView index as the indexer writes it, in Postgres (schema appview), as role `indexer`. Tap delivers at least
// once and in order per repo, so each write is idempotent and a revision older than the stored one changes nothing
// (TIDs sort as strings). A record of a DID whose unset.sh account was erased (app.erased_member) is not stored, and an
// account its host deleted loses its records. An event that says an inactive account is active only has its PDS asked
// (account-checks.ts), which lifts it.
// shortcut: a delete leaves nothing behind, so an older create replayed after it brings the record back until its delete
// is replayed too. Tap replays up to 10 s of acknowledged events when it is killed, since it keeps acks in batches.
// Keep a deleted revision per account before the indexer reads any feed that replays more.
// Raw SQL where a write depends on another table or on the row it replaces, and for the row lock.
import { createDb, type Db, type Pool, type Tx } from "@unset-sh/db";
import { appviewPageChange, appviewRecord } from "@unset-sh/db/schema";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { asIndexed, isMainPage, type TapEvent } from "../tap/event.ts";
import { PUBLIC_RECORDS } from "../tap/public-records.ts";

type RecordEvent = Omit<Extract<TapEvent, { type: "record" }>, "id" | "type" | "reread">;

/** A record as the member's PDS lists it. */
export type ListedRecord = Pick<RecordEvent, "collection" | "rkey"> & { readonly cid: string; readonly value: unknown };

async function writeRecord(db: Db | Tx, event: RecordEvent): Promise<boolean> {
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

/** `writeRecord` for a main page; a change of who may see it is queued for the page job in the same transaction. */
async function writeMainPage(tx: Tx, event: RecordEvent): Promise<void> {
  const { did, collection, rkey, write } = event;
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
}

export type IndexWriter = ReturnType<typeof createIndexWriter>;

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
      if (isMainPage(event.collection, event.rkey)) await db.transaction((tx) => writeMainPage(tx, event));
      else await writeRecord(db, event);
    },

    /** The next `limit` accounts after `after` with records here, but for those whose host does not serve them. */
    async accounts(after: string, limit: number): Promise<readonly string[]> {
      const rows = await db.execute<{ did: string }>(sql`
        SELECT DISTINCT r.did FROM appview.record r
        WHERE r.did > ${after} AND NOT EXISTS (SELECT 1 FROM appview.account a WHERE a.did = r.did AND NOT a.active)
        ORDER BY r.did LIMIT ${limit}`);
      return rows.map(({ did }) => did);
    },

    /** The collections `did` has records of here: what a comparison has to list. */
    async collectionsOf(did: string): Promise<readonly string[]> {
      const rows = await db
        .selectDistinct({ collection: appviewRecord.collection })
        .from(appviewRecord)
        .where(eq(appviewRecord.did, did));
      return rows.map(({ collection }) => collection);
    },

    /**
     * Makes the index's records of `did` in `collections` what the PDS had at `rev`: `listed`, every record it holds in
     * them. Tap never reports some deletes (indigo #1561) nor what it could not check. A write newer than `rev` is
     * left alone, and one of a type that is not public goes. A record missing here is not added: a
     * delete Tap reported since `rev` leaves nothing to tell it by.
     */
    async compare(
      did: string,
      rev: string,
      collections: readonly string[],
      listed: readonly ListedRecord[],
    ): Promise<{ readonly removed: number; readonly corrected: number }> {
      const there = new Map(listed.map((record) => [`${record.collection}/${record.rkey}`, record]));
      return await db.transaction(async (tx) => {
        const rows = await tx
          .select({ collection: appviewRecord.collection, rkey: appviewRecord.rkey, cid: appviewRecord.cid })
          .from(appviewRecord)
          .where(
            and(
              eq(appviewRecord.did, did),
              lte(appviewRecord.rev, rev),
              inArray(appviewRecord.collection, [...collections]),
            ),
          )
          .orderBy(appviewRecord.collection, appviewRecord.rkey)
          .for("update");
        const done = { removed: 0, corrected: 0 };
        for (const { collection, rkey, cid } of rows) {
          const now = there.get(`${collection}/${rkey}`);
          if (now?.cid === cid && PUBLIC_RECORDS.has(collection)) continue;
          const write =
            now === undefined
              ? ({ action: "delete" } as const)
              : asIndexed(collection, rkey, { action: "update", cid: now.cid, value: now.value as object });
          const event = { did, collection, rkey, rev, write };
          await (isMainPage(collection, rkey) ? writeMainPage(tx, event) : writeRecord(tx, event));
          done[write.action === "delete" ? "removed" : "corrected"] += 1;
        }
        return done;
      });
    },
  };
}
