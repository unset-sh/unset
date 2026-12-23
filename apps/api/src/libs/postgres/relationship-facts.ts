// What OpenFGA should hold, read from the rows Postgres decides by, for `bun run authz:compare`
// (../openfga/compare-cli.ts). As `backend`.
// Raw SQL for the level, which depends on whether it was verified.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { pluginInstallation } from "@unset-sh/db/schema";
import type { Pool } from "./pool.ts";

/** How many erasures are under way: while any is, Postgres refuses what the member's own rows still allow. */
export async function erasuresPending(pool: Pool): Promise<number> {
  const [row] = await createDb(pool).execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM app.erasure_pending`,
  );
  if (row === undefined) throw new Error("postgres: no count");
  return row.count;
}

type Member = { did: string; visibility: "public" | "signed-in" | "owner-only" };

/** Every member, and who may see their page, by the rules Postgres decides with (authorizer.ts). */
export async function membersHeld(pool: Pool): Promise<readonly Member[]> {
  return await createDb(pool).execute<Member>(sql`
    SELECT m.did, CASE WHEN l.verified THEN l.visibility ELSE 'owner-only' END AS visibility
      FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
     WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)`);
}

type Installation = { did: string; plugin: string; enabled: boolean; operations: string[] };

export async function installationsHeld(pool: Pool): Promise<readonly Installation[]> {
  return await createDb(pool)
    .select({
      did: pluginInstallation.did,
      plugin: pluginInstallation.plugin,
      enabled: pluginInstallation.enabled,
      operations: sql<string[]>`${pluginInstallation.operations}`,
    })
    .from(pluginInstallation);
}
