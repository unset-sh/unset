// The pages whose audiences are owed a publication (domains/profile/copies.ts), in app.page_unpublished as `backend`.
import type { Unpublished } from "../../domains/profile/copies.ts";
import type { Pool } from "./pool.ts";

/** Longer than a save takes, so one still under way ends its own row. */
const SAVING = "1 minute";

export function createPageUnpublished(pool: Pool): Unpublished & {
  /** Queues each page whose publication a save left behind, unless it is queued already. */
  wake(): Promise<void>;
} {
  return {
    // Refused, and so is the change it is for, once the member's erasure has begun.
    async expect(did) {
      const [row] = (await pool`
        INSERT INTO app.page_unpublished (did)
        SELECT ${did}::text
         WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
           AND NOT EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did})
        ON CONFLICT (did) DO UPDATE SET version = pg_catalog.gen_random_uuid(), since = now()
        RETURNING version`) as { version: string }[];
      if (row === undefined) throw new Error("page publication not recorded");
      return row.version;
    },
    async owed(did) {
      const [row] = (await pool`SELECT version FROM app.page_unpublished WHERE did = ${did}`) as { version: string }[];
      return row?.version ?? null;
    },
    async clear(did, version) {
      await pool`DELETE FROM app.page_unpublished WHERE did = ${did} AND version = ${version}::uuid`;
    },
    async forget(did) {
      await pool`DELETE FROM app.page_unpublished WHERE did = ${did}`;
    },
    async wake() {
      await pool`
        INSERT INTO appview.page_change (did)
        SELECT did FROM app.page_unpublished WHERE since < now() - ${SAVING}::interval
        ON CONFLICT (did) DO NOTHING`;
    },
  };
}
