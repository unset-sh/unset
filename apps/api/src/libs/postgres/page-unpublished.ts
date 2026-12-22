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
    async expect(did) {
      const [row] = (await pool`
        INSERT INTO app.page_unpublished (did) VALUES (${did})
        ON CONFLICT (did) DO UPDATE SET version = pg_catalog.gen_random_uuid(), since = now()
        RETURNING version`) as { version: string }[];
      if (row === undefined) throw new Error("page publication not recorded");
      return row.version;
    },
    async owed(did) {
      const [row] = (await pool`SELECT 1 AS owed FROM app.page_unpublished WHERE did = ${did}`) as unknown[];
      return row !== undefined;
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
