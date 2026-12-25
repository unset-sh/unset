// Whose own data server may be asked for a picture (`PictureServersPort`), from what is known here: nobody is asked
// before this answers. An account that is erased here, being erased, or not served by its host (then
// for all but its owner) is refused first, whatever a table still holds of it. Known is an account whose profile is in the AppView index,
// also while nobody confirmed it, or one that signed in here: the index does not hear of an account on every server, and then holds no word of whether its
// host serves it.
// As `backend`, which reads these tables. Raw SQL: one answer from several tables, which the builder has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import type { PictureServersPort } from "../../modules/image/contracts.ts";
import { PROFILE_COLLECTION } from "../../shared/records/profile.ts";
import { MAIN_PAGE } from "../../shared/documents/visibility.ts";
import type { Pool } from "./pool.ts";

export function createPictureServers(pool: Pool): PictureServersPort {
  const db = createDb(pool);
  return {
    async mayAsk(did) {
      const [row] = await db.execute<{ leaving: boolean; inactive: boolean; recorded: boolean; known: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ${did}) AS leaving,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${did} AND NOT active) AS inactive,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${did}) AS recorded,
          EXISTS (SELECT 1 FROM appview.record
              WHERE did = ${did} AND collection = ${PROFILE_COLLECTION} AND rkey = ${MAIN_PAGE})
            OR EXISTS (SELECT 1 FROM app.member WHERE did = ${did}) AS known`);
      if (row === undefined) throw new Error("no answer about an account");
      if (row.leaving) return "never";
      if (row.inactive) return "owner_only";
      if (!row.known) return "unknown";
      return row.recorded ? "yes" : "once_active";
    },
  };
}
