// The AppView's index (schema appview, written by the indexer process from Tap), as `backend`, which may only read it. A copy
// of members' public records, never authoritative: a record it lacks may simply not be indexed yet, so a miss is not
// a "not found" and the caller asks the member's PDS.
import { SHARED_VISIBILITIES } from "@unset-sh/authz/visibility";
import type { PersonCandidate } from "../../domains/profile/people.ts";
import type { PublicRecordRead } from "../../domains/page/public-page.ts";
import type { Pool } from "./pool.ts";

/** A Lexicon `datetime` (RFC 3339 with a zone); Postgres still checks the date exists before it is read as one. */
const DATETIME = String.raw`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$`;

export function createAppviewIndex(pool: Pool) {
  return {
    /** The indexed record, or undefined when the index has none, cannot answer, or the account was erased from unset.sh. */
    async read(did: string, collection: string, rkey: string): Promise<PublicRecordRead | undefined> {
      try {
        const rows = (await pool`
          SELECT r.value FROM appview.record r
          LEFT JOIN appview.account a ON a.did = r.did
          WHERE r.did = ${did} AND r.collection = ${collection} AND r.rkey = ${rkey} AND a.active IS NOT FALSE
            AND NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = r.did)`) as {
          value: unknown;
        }[];
        return rows[0] === undefined ? undefined : { ok: true, value: rows[0].value };
      } catch {
        return undefined;
      }
    },

    /** Whether the account deleted its unset.sh account and has not signed in since (app.erased_member). Throws when the database cannot answer. */
    async erased(did: string): Promise<boolean> {
      const rows = (await pool`SELECT 1 FROM app.erased_member WHERE did = ${did}`) as unknown[];
      return rows.length > 0;
    },

    /**
     * Up to `limit` active accounts with a profile and an unset.sh account they have not deleted (app.erased_member), whose
     * indexed main page someone other than its owner may see (no page or no level reads as public, an unknown level as
     * owner-only) and is not closed until its record is read again (app.profile_level, authorizer.ts), whose handle, display name or description holds `words` (every one, when null),
     * handle prefixes first, then the latest profile edits or, for "joined", the newest `createdAt` the profile records
     * (one in the future or not an ISO 8601 UTC time goes last), from `offset` on. DIDs in `excluded` are left out first.
     * Throws when the database cannot answer.
     * shortcut: ILIKE scans every profile row; add a pg_trgm index on handle, displayName and description once a search is slow.
     */
    async people(
      words: string | null,
      limit: number,
      excluded: readonly string[],
      offset = 0,
      order: "updated" | "joined" = "updated",
    ): Promise<readonly PersonCandidate[]> {
      const joined = order === "joined";
      const now = new Date().toISOString();
      const escaped = words?.replace(/[\\%_]/g, "\\$&") ?? null;
      const contains = escaped === null ? null : `%${escaped}%`;
      const prefix = escaped === null ? null : `${escaped}%`;
      return await pool<PersonCandidate[]>`
        SELECT p.did, a.handle, p.value FROM appview.record p
        LEFT JOIN appview.account a ON a.did = p.did
        LEFT JOIN appview.record g ON g.did = p.did AND g.collection = 'sh.unset.actor.page' AND g.rkey = 'self'
        WHERE p.collection = 'sh.unset.actor.profile' AND p.rkey = 'self' AND a.active IS NOT FALSE
          AND (g.value->'visibility' IS NULL OR g.value->>'visibility' = ANY(${SHARED_VISIBILITIES}::text[]))
          AND NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = p.did)
          AND NOT EXISTS (SELECT 1 FROM app.profile_level l
            WHERE l.did = p.did AND NOT l.verified AND l.read_at > '-infinity')
          AND p.did <> ALL(${excluded}::text[])
          AND (${contains}::text IS NULL OR a.handle ILIKE ${contains} OR p.value->>'displayName' ILIKE ${contains}
            OR p.value->>'description' ILIKE ${contains})
        ORDER BY coalesce(a.handle ILIKE ${prefix}, false) DESC,
          CASE WHEN ${joined}::boolean AND p.value->>'createdAt' ~ ${DATETIME}
              AND pg_input_is_valid(p.value->>'createdAt', 'timestamptz')
            THEN CASE WHEN (p.value->>'createdAt')::timestamptz <= ${now}::timestamptz
              THEN (p.value->>'createdAt')::timestamptz END END DESC NULLS LAST,
          p.indexed_at DESC, p.did
        LIMIT ${limit} OFFSET ${offset}`;
    },
  };
}

export type AppviewIndex = ReturnType<typeof createAppviewIndex>;
