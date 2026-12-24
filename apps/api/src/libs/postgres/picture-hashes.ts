// The PDQ hashes of picture files the known-abuse screen cleared (modules/image/found-pictures.ts), one row for each file
// by its SHA-256, as `backend`. A row is what the image worker answered for the file, not a verdict, so a new list is
// asked of the same row. No account is stored with it.
import { compile, createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { pictureHashes, type PictureHashes } from "../../modules/image/contracts.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

/** How long a row stays after its picture was last looked at. */
const KEEP_DAYS = 365;
/** A look moves the day on only after so long, so that most looks write nothing. */
const SEEN_EVERY_DAYS = 30;
const BATCH = 5_000;
const MAX_BATCHES = 20;

export function createPictureHashes(
  pool: Pool,
): PictureHashes & { readonly sweep: (options?: { readonly signal?: AbortSignal }) => Promise<number> } {
  const db = createDb(pool);
  return {
    async get(file) {
      const [row] = await db.execute<{ pdqs: unknown; held: string }>(sql`
        WITH seen AS (
          UPDATE app.picture_hash SET seen_on = CURRENT_DATE
           WHERE file = decode(${file}, 'hex') AND seen_on < CURRENT_DATE - ${SEEN_EVERY_DAYS}::int)
        SELECT pdqs, pdqs::text AS held FROM app.picture_hash WHERE file = decode(${file}, 'hex')`);
      const pdqs = pictureHashes(row?.pdqs);
      // One that is no answer of the worker goes, so that the file is hashed again and its hashes take the place. Only
      // while it is what was read: another process may have put good ones there since.
      if (row !== undefined && pdqs === undefined)
        await db.execute(sql`
          DELETE FROM app.picture_hash WHERE file = decode(${file}, 'hex') AND pdqs = ${row.held}::text::jsonb`);
      return pdqs;
    },
    async keep(file, pdqs) {
      await db.execute(sql`
        INSERT INTO app.picture_hash AS row (file, pdqs)
        VALUES (decode(${file}, 'hex'), ${JSON.stringify(pdqs)}::text::jsonb)
        ON CONFLICT (file) DO UPDATE SET seen_on = CURRENT_DATE WHERE row.seen_on < CURRENT_DATE`);
    },
    /** Deletes the rows nobody has looked at for a year, at most `BATCH * MAX_BATCHES` in one run, and counts them. */
    async sweep(options) {
      let swept = 0;
      for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const { count } = await untilAbort(
          compile<unknown[] & { count: number }>(
            pool,
            db.execute(sql`
              WITH old AS (
                SELECT file FROM app.picture_hash WHERE seen_on < CURRENT_DATE - ${KEEP_DAYS}::int
                ORDER BY seen_on LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
              DELETE FROM app.picture_hash AS row USING old WHERE row.file = old.file`),
          ),
          options?.signal,
        );
        swept += count;
        if (count < BATCH) break;
      }
      return swept;
    },
  };
}
