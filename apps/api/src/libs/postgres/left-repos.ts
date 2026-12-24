// Which repos Tap has to forget and which to follow again: those of members who deleted their account, and of those who
// are back. The deletion itself writes the row, as `backend`, so a member who comes back before the reader has looked is
// found as well. The rest is the reader's, as role `indexer`. A row stays until Tap is seen to follow the repo again.
// A member of whom the index misses something is put here too, as if they were back, so that Tap reads their repo anew.
// Raw SQL for the comparison with app.erased_member and for Postgres's own clock.
import { createDb, type Pool } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { holdingRecords, noteDeletion } from "./appview-ingest.ts";

/** Members of whom Tap may hold something, as asked at `at`. */
type Leaving = { readonly dids: readonly string[]; readonly at: string };
/** A member who is back; `leftAt` names the deletion they are back from. */
type Back = { readonly did: string; readonly leftAt: string };
/** Tap was told to follow the repo, `long` ago or not; `seen`: it has sent something of it since. */
export type Added = Back & { readonly seen: boolean; readonly long: boolean };

/** Has the reader see to what Tap keeps of `did`: run it in the transaction that writes app.erased_member. */
export const repoLeft = (did: string) => sql`
  INSERT INTO appview.left_repo (did) VALUES (${did})
  ON CONFLICT (did) DO UPDATE SET removed_at = NULL, added_at = NULL, left_at = clock_timestamp()`;

const isBack = sql`NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = l.did)`;

export type LeftRepos = ReturnType<typeof createLeftRepos>;

export function createLeftRepos(pool: Pool) {
  const db = createDb(pool);
  const list = (values: readonly string[]) => sql`${sql.param([...values])}::text[]`;
  /** The rows of `back`, but for anyone who has left again since. */
  const still = (back: readonly Back[]) => sql`${isBack} AND (l.did, l.left_at) IN (
    SELECT did, left_at::timestamptz
      FROM unnest(${list(back.map(({ did }) => did))}, ${list(back.map(({ leftAt }) => leftAt))}) AS b (did, left_at))`;
  return {
    /** Up to `limit` members who are gone and whose repo Tap was not told to remove, or has sent something of since. */
    async leaving(limit: number): Promise<Leaving> {
      return await db.transaction(async (tx) => {
        // For a deletion from before this table, or by a release that does not write it.
        await tx.execute(sql`
          INSERT INTO appview.left_repo (did)
          SELECT e.did FROM app.erased_member e
          WHERE NOT EXISTS (SELECT 1 FROM appview.left_repo l WHERE l.did = e.did) LIMIT ${limit}
          ON CONFLICT (did) DO NOTHING`);
        const rows = await tx.execute<{ did: string; at: string }>(sql`
          SELECT l.did, clock_timestamp()::text AS at FROM appview.left_repo l JOIN app.erased_member e ON e.did = l.did
          WHERE l.removed_at IS NULL OR l.seen_at >= l.removed_at LIMIT ${limit}`);
        return { dids: rows.map(({ did }) => did), at: rows[0]?.at ?? "" };
      });
    },

    /** Tap removed them; one it sent something of since `at` stays due. */
    async removed({ dids, at }: Leaving): Promise<void> {
      await db.execute(sql`
        UPDATE appview.left_repo SET removed_at = ${at}::timestamptz, added_at = NULL WHERE did = ANY(${list(dids)})`);
    },

    /** Tap sent something of `did`: if it was told to remove that repo, it holds it again. */
    async seen(did: string): Promise<void> {
      await db.execute(sql`UPDATE appview.left_repo SET seen_at = clock_timestamp() WHERE did = ${did}`);
    },

    /** Has Tap read the repo of `did` from the start: the index misses something of it. */
    async readAgain(did: string): Promise<void> {
      await db.execute(sql`INSERT INTO appview.left_repo (did) VALUES (${did}) ON CONFLICT (did) DO NOTHING`);
    },

    /** Up to `limit` members who are back and whose repo Tap has yet to be told to follow. */
    async returning(limit: number): Promise<readonly Back[]> {
      return await db.execute<Back>(sql`
        SELECT l.did, l.left_at::text AS "leftAt" FROM appview.left_repo l
        WHERE ${isBack} AND l.added_at IS NULL LIMIT ${limit}`);
    },

    /** Tap is about to be told to follow them: what it sends from here on is of the repo as it is now. */
    async adding(back: readonly Back[]): Promise<void> {
      await db.execute(sql`
        UPDATE appview.left_repo l SET added_at = clock_timestamp(), removed_at = NULL WHERE ${still(back)}`);
    },

    /** Up to `limit` members after `after` whose repo Tap was told to follow; `longMs` ago is long. */
    async added(after: string, limit: number, longMs: number): Promise<readonly Added[]> {
      return await db.execute<Added>(sql`
        SELECT l.did, l.left_at::text AS "leftAt", l.seen_at >= l.added_at AS seen,
          l.added_at <= clock_timestamp() - ${longMs} * interval '1 millisecond' AS long
        FROM appview.left_repo l
        WHERE ${isBack} AND l.added_at IS NOT NULL AND l.did > ${after} ORDER BY l.did LIMIT ${limit}`);
    },

    /** Tap does not follow them after all, so it is to be told again. */
    async lost(back: readonly Back[]): Promise<void> {
      await db.execute(sql`UPDATE appview.left_repo l SET added_at = NULL WHERE ${still(back)}`);
    },

    /**
     * Tap follows them again and has read their repo up to `rev`, and nothing is left to do. What it sends of the repo
     * from before that, however late, still waits to be confirmed: `rev` takes the place of their last delete here, which
     * nobody knows any more.
     */
    async followed(back: Back, rev: string): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.execute(holdingRecords(back.did));
        const gone = await tx.execute(sql`DELETE FROM appview.left_repo l WHERE ${still([back])} RETURNING l.did`);
        if (gone.length > 0) await noteDeletion(tx, back.did, rev);
      });
    },
  };
}
