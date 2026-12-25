// The AppView's index (schema appview, written by the indexer process from Tap), as `backend`, which may only read it. A copy
// of members' public records, never authoritative: a record it lacks may simply not be indexed yet, so `missing` is not
// a "not found" and the caller asks the member's PDS. So is one that Tap sent again and that may be deleted since
// (`unconfirmed`, appview-ingest.ts). `hidden` and `unavailable` are answers: neither is read elsewhere.
// Raw SQL: each read answers from several tables at once, which the builder has no FROM for.
import { createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { BEHIND, isAvatarGone, type Narrowing, pictureRow, WHOLE_PAGE } from "../../shared/documents/narrowing.ts";
import { SHARED_VISIBILITIES } from "@unset-sh/authz/visibility";
import type { PersonCandidate } from "../../modules/search/people.ts";
import type { Had, RepoKnown } from "../../shared/documents/public-page.ts";
import { chosenAvatar } from "../../shared/records/profile.ts";
import { newestOf, reachedOf } from "./page-narrowings.ts";
import type { Pool } from "./pool.ts";

/** A Lexicon `datetime` (RFC 3339 with a zone); Postgres still checks the date exists before it is read as one. */
const DATETIME = String.raw`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$`;

export type IndexRead =
  | {
      readonly state: "found";
      readonly value: unknown;
      readonly cid: string;
      readonly rev: string;
      readonly since: string | null;
      readonly live: boolean;
    }
  /** Not indexed, for an account nothing hides, or indexed and confirmed by nobody. `known`: of the account's repo. */
  | { readonly state: "missing"; readonly known?: RepoKnown }
  /** The account was erased from unset.sh or is being erased, or its host does not serve it. */
  | { readonly state: "hidden" }
  | { readonly state: "unavailable" };

/**
 * `erased`: it deleted its unset.sh account and has not agreed to the terms since (app.erased_member), or that is under way
 * (app.erasure_pending). `inactive`: its host does
 * not serve it. `unrecorded`: Tap never reported it, or does not hear of it now (`covered`).
 */
export type Standing = "erased" | "inactive" | "active" | "unrecorded" | "unavailable";

const standingIn = (
  { erased, active }: { readonly erased: boolean; readonly active: boolean | null },
  covered: boolean,
): Standing => {
  if (erased) return "erased";
  if (active === null || (active && !covered)) return "unrecorded";
  return active ? "active" : "inactive";
};

type Row = {
  readonly found: boolean;
  readonly value: unknown;
  readonly cid: string;
  readonly rev: string;
  readonly since: string | null;
  readonly live: boolean;
  readonly newest: string | null;
  readonly reached: string | null;
};
/**
 * What a read gives of `r`, the row of `did` at the asked place if there is one. Without `newest` for the `owner`, who sees
 * what their PDS has, however old, and also when nobody can tell what is unfinished. An account that is not `covered`
 * is on a server Tap does not listen to: its rows can be old for good, so each is missing, with what is known of its repo.
 */
const columnsOf = (did: string, owner: boolean, covered: boolean) => {
  const missing = covered ? sql`(r.did IS NULL OR r.unconfirmed)` : sql`true`;
  return sql`NOT ${missing} AS found, r.value, r.cid, r.rev,
  r.since_rev AS since, coalesce(r.seen_live, false) AS live,
  CASE WHEN ${missing} THEN ${owner ? sql`NULL` : newestOf(did)} END AS newest,
  CASE WHEN ${missing} THEN ${owner ? sql`NULL` : reachedOf(did)} END AS reached`;
};
const readOf = ({ found, value, cid, rev, since, live, newest, reached }: Row): IndexRead =>
  found
    ? { state: "found", value, cid, rev, since, live }
    : { state: "missing", ...(newest === null ? {} : { known: { newest, reached } }) };

export function createAppviewIndex(pool: Pool) {
  const db = createDb(pool);
  /** What the index says of each of the DID's records `rkeys` in `collection`, in that order, from one query. */
  async function readAll(
    did: string,
    collection: string,
    rkeys: readonly string[],
    covered: boolean,
    owner = false,
  ): Promise<readonly IndexRead[]> {
    try {
      const rows = await db.execute<Row & { hidden: boolean }>(sql`
        SELECT EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ${did})
            OR EXISTS (SELECT 1 FROM appview.account WHERE did = ${did} AND NOT active) AS hidden,
          ${columnsOf(did, owner, covered)}
        FROM unnest(${sql.param(rkeys)}::text[]) WITH ORDINALITY AS asked (rkey, place) LEFT JOIN appview.record r
          ON r.did = ${did} AND r.collection = ${collection} AND r.rkey = asked.rkey
        ORDER BY asked.place`);
      return rkeys.map((_, place) => {
        const row = rows[place];
        if (row === undefined) return { state: "unavailable" };
        if (row.hidden) return { state: "hidden" };
        return readOf(row);
      });
    } catch {
      return rkeys.map(() => ({ state: "unavailable" }));
    }
  }

  return {
    readAll,

    /**
     * The DID's standing and its record under `rkey` in each of `collections`, in that order, from one query: what a
     * page is made of but for its cards, which are asked for once it is known which of them the reader may have.
     */
    async open(
      did: string,
      rkey: string,
      collections: readonly string[],
      covered: boolean,
      owner = false,
    ): Promise<{ readonly standing: Standing; readonly records: readonly IndexRead[] }> {
      try {
        const rows = await db.execute<Row & { erased: boolean; active: boolean | null }>(sql`
          SELECT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
              OR EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${did}) AS erased,
            (SELECT active FROM appview.account WHERE did = ${did}) AS active,
            ${columnsOf(did, owner, covered)}
          FROM unnest(${sql.param(collections)}::text[]) WITH ORDINALITY AS asked (collection, place)
            LEFT JOIN appview.record r
              ON r.did = ${did} AND r.collection = asked.collection AND r.rkey = ${rkey}
          ORDER BY asked.place`);
        const [first] = rows;
        if (first === undefined || rows.length !== collections.length) throw new Error("the index answered too little");
        const standing = standingIn(first, covered);
        const hidden = standing === "erased" || standing === "inactive";
        return {
          standing,
          records: rows.map((row): IndexRead => (hidden ? { state: "hidden" } : readOf(row))),
        };
      } catch {
        return { standing: "unavailable", records: collections.map(() => ({ state: "unavailable" })) };
      }
    },

    async read(did: string, collection: string, rkey: string, covered: boolean, owner = false): Promise<IndexRead> {
      const [found] = await readAll(did, collection, [rkey], covered, owner);
      return found ?? { state: "unavailable" };
    },

    async standing(did: string, covered: boolean): Promise<Standing> {
      try {
        const [row] = await db.execute<{
          erased: boolean;
          active: boolean | null;
        }>(sql`
          SELECT EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ${did}) AS erased,
            (SELECT active FROM appview.account WHERE did = ${did}) AS active`);
        return row === undefined ? "unavailable" : standingIn(row, covered);
      } catch {
        return "unavailable";
      }
    },

    /**
     * Up to `limit` active accounts with a profile and no unset.sh account they deleted or began to, whose indexed main
     * page someone other than its owner may see (no page or no level reads as public, an unknown level as owner-only)
     * and no unfinished change closes (narrowing.ts). As authorizer.ts decides, a member's page is open only once its
     * record confirmed the level (app.profile_level), and one who saved none has nothing to confirm; of someone who
     * never signed in, their record decides, and a level without its account keeps them out. Of these, those whose
     * handle, display name or description holds `words` (every one, when null), handle prefixes first, then the latest
     * profile edits or, for "joined", the newest `createdAt` the profile records (one in the future or not an ISO 8601
     * UTC time goes last), from `offset` on. Nobody is listed whose profile or page
     * is unconfirmed. DIDs in `excluded` are left out first. Throws when the database cannot
     * answer.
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
      const rows = await db.execute<
        PersonCandidate & Had & { deletion: Pick<Narrowing, "state" | "sourceCid"> | null }
      >(sql`
        SELECT p.did, p.value, p.since_rev AS since, coalesce(p.seen_live, false) AS live,
          (SELECT jsonb_build_object('state', d.state, 'sourceCid', d.source_cid) FROM app.page_narrowing d
            WHERE d.did = p.did AND d.card = ${pictureRow("")} || (p.value->'avatar'->'ref'->>'$link')) AS deletion,
          (${contains}::text IS NOT NULL AND (p.value->>'displayName' ILIKE ${contains}) IS NOT TRUE
            AND (p.value->>'description' ILIKE ${contains}) IS NOT TRUE) AS "byHandle"
        FROM appview.record p
        LEFT JOIN appview.account a ON a.did = p.did
        LEFT JOIN appview.record g ON g.did = p.did AND g.collection = 'sh.unset.actor.page' AND g.rkey = 'self'
        WHERE p.collection = 'sh.unset.actor.profile' AND p.rkey = 'self' AND a.active IS NOT FALSE
          AND NOT p.unconfirmed AND g.unconfirmed IS NOT TRUE
          AND (g.value->'visibility' IS NULL OR g.value->>'visibility' = ANY(${sql.param(SHARED_VISIBILITIES)}::text[]))
          AND NOT EXISTS (SELECT 1 FROM app.account_leaving e WHERE e.did = p.did)
          AND NOT EXISTS (SELECT 1 FROM app.page_narrowing n
            WHERE n.did = p.did AND n.level <> ALL(${sql.param(SHARED_VISIBILITIES)}::text[])
              AND CASE n.card
                WHEN ${WHOLE_PAGE} THEN n.state <> 'finished' OR (g.seen_live AND g.since_rev > n.rev) IS NOT TRUE
                WHEN ${BEHIND} THEN (g.seen_live OR g.since_rev <= n.rev) IS NOT TRUE
                ELSE false END)
          AND CASE WHEN EXISTS (SELECT 1 FROM app.member m WHERE m.did = p.did)
            THEN coalesce((SELECT l.verified FROM app.profile_level l WHERE l.did = p.did), g.did IS NULL)
            ELSE NOT EXISTS (SELECT 1 FROM app.profile_level l WHERE l.did = p.did) END
          AND p.did <> ALL(${sql.param(excluded)}::text[])
          AND (${contains}::text IS NULL OR a.handle ILIKE ${contains} OR p.value->>'displayName' ILIKE ${contains}
            OR p.value->>'description' ILIKE ${contains})
        ORDER BY coalesce(a.handle ILIKE ${prefix}, false) DESC,
          CASE WHEN ${joined}::boolean AND p.value->>'createdAt' ~ ${DATETIME}
              AND pg_input_is_valid(p.value->>'createdAt', 'timestamptz')
            THEN CASE WHEN (p.value->>'createdAt')::timestamptz <= ${now}::timestamptz
              THEN (p.value->>'createdAt')::timestamptz END END DESC NULLS LAST,
          p.indexed_at DESC, p.did
        LIMIT ${limit} OFFSET ${offset}`);
      return rows.map(({ did, value, byHandle, since, live, deletion }) => {
        const file = chosenAvatar(value);
        const changes = file === undefined || deletion === null ? [] : [{ ...deletion, card: pictureRow(file) }];
        const avatarGone = file !== undefined && isAvatarGone(changes, file, { since, live });
        return { did, value, byHandle, ...(avatarGone ? { avatarGone } : {}) };
      });
    },
  };
}

export type AppviewIndex = ReturnType<typeof createAppviewIndex>;
