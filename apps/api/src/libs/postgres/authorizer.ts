// The Authorizer port (domains/authz) decided from Postgres, as `backend`. Each decision reads the facts where they are
// kept: app.member (Better Auth's accounts) says who owns a profile and an account, app.erased_member whose are gone,
// app.plugin_installation what a plugin may do, and app.profile_level who sees a page. Only the level is written for
// this: the choice itself is a record on the member's PDS. A fact that is missing denies; a read that fails or takes
// too long is `unavailable`. Nothing here opens a page to followers, friends or chosen people: their spaces do.
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import type { SecondAnswer } from "../../domains/authz/comparison.ts";
import type { AuthzFacts, Authorizer, Principal, ReadAt, Resource } from "../../domains/authz/index.ts";
import type { Standing } from "../../domains/authz/public-page.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { ping } from "@unset-sh/db";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

/** A decision that takes longer is `unavailable`. Well under the role's own statement timeout of 2 seconds. */
const TIMEOUT_MS = 500;

type Facts = {
  readonly owned: boolean;
  readonly level: string | null;
  /** Whether the page's own record confirmed `level`; one it has not opens the page to nobody else. */
  readonly verified: boolean;
  readonly granted: boolean;
};

export function createPostgresAuthorizer({
  pool,
  log,
  timeoutMs = TIMEOUT_MS,
}: {
  readonly pool: Pool;
  readonly log: Logger;
  readonly timeoutMs?: number;
}): Authorizer & {
  /** The decision, and whether it denies only because the level is not verified (domains/authz/comparison.ts). */
  readonly answer: (principal: Principal, action: string, resource: Resource) => Promise<SecondAnswer>;
} {
  /**
   * One statement, so one snapshot: an erasure or a withdrawal is seen whole or not at all. `owned` is the one place that
   * closes everything of a member's, and `level` the one that says who else reads their page: a further reason to close
   * an account, or a restriction not yet carried out, joins the query there.
   */
  const read = async (owner: string, plugin: string | null, operation: string | null): Promise<Facts> => {
    const [row] = (await untilAbort(
      pool`
        SELECT EXISTS (SELECT 1 FROM app.member WHERE did = ${owner})
             AND NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${owner}) AS owned,
          l.visibility AS level, coalesce(l.verified, false) AS verified,
          EXISTS (SELECT 1 FROM app.plugin_installation
             WHERE did = ${owner} AND plugin = ${plugin}::text AND enabled
               AND operations @> to_jsonb(${operation}::text)) AS granted
          FROM (VALUES (1)) AS one LEFT JOIN app.profile_level l ON l.did = ${owner}`,
      AbortSignal.timeout(timeoutMs),
    )) as Facts[];
    if (row === undefined) throw new Error("postgres: no answer");
    return row;
  };

  const answer = async (principal: Principal, action: string, resource: Resource): Promise<SecondAnswer> => {
    const { owner, plugin } = partsOf(resource);
    if (owner === null) return { decision: "deny", unverified: false };
    const operation =
      resource.kind === "installation" ? (OPERATION_NAMES.find((name) => grantOf(name) === action) ?? null) : null;
    try {
      const facts = await read(owner, plugin, operation);
      const may = (level: string | null) => allowed(principal, action, resource.kind, owner, { ...facts, level });
      if (may(facts.verified ? facts.level : null)) return { decision: "allow", unverified: false };
      return { decision: "deny", unverified: may(facts.level) };
    } catch {
      // The line says only that it happened; a driver's message can quote the DID.
      log.logError(new Error("postgres: no decision"));
      return { decision: "unavailable", unverified: false };
    }
  };

  return {
    answer,
    may: async (principal, action, resource) => (await answer(principal, action, resource)).decision,
    ready: () =>
      ping(pool).then(
        () => true,
        () => false,
      ),
  };
}

/** Whose resource it is, and which plugin's for an installation (`<DID>/<plugin>`). A null owner is no member's DID. */
function partsOf({ kind, id }: Resource): { owner: string | null; plugin: string | null } {
  if (kind !== "installation") return { owner: parseDid(id), plugin: null };
  const slash = id.lastIndexOf("/");
  return { owner: parseDid(id.slice(0, Math.max(slash, 0))), plugin: id.slice(slash + 1) };
}

/** The rules, in order: a page or account nobody owns is closed to all, then the owner's own, then the page's level. */
function allowed(
  principal: Principal,
  action: string,
  kind: Resource["kind"],
  owner: string,
  facts: Omit<Facts, "verified">,
): boolean {
  if (!facts.owned) return false;
  const isOwner = principal.kind === "member" && principal.did === owner;
  switch (kind) {
    case "account":
      return isOwner;
    case "installation":
      return isOwner && facts.granted;
    case "profile": {
      if (isOwner) return true;
      const toMembers = principal.kind === "member" && (facts.level === "public" || facts.level === "signed-in");
      if (action === "read") return facts.level === "public" || toMembers;
      return action === "read_signed_in" && toMembers;
    }
    default:
      return false;
  }
}

/** Each owner's standing for domains/authz/public-page.ts, in one statement. */
export const createStandings =
  (pool: Pool, timeoutMs = TIMEOUT_MS) =>
  async (owners: readonly Did[]): Promise<ReadonlyMap<Did, Standing>> => {
    const rows = (await untilAbort(
      pool`
        SELECT o.did,
          CASE
            WHEN EXISTS (SELECT 1 FROM app.erased_member WHERE did = o.did) THEN 'closed'
            WHEN EXISTS (SELECT 1 FROM app.member WHERE did = o.did) THEN 'member'
            WHEN EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = o.did)
              OR EXISTS (SELECT 1 FROM app.profile_level WHERE did = o.did) THEN 'closed'
            ELSE 'outsider'
          END AS standing
        FROM jsonb_array_elements_text(${JSON.stringify(owners)}::text::jsonb) AS o (did)`,
      AbortSignal.timeout(timeoutMs),
    )) as { did: Did; standing: Standing }[];
    return new Map(rows.map(({ did, standing }) => [did, standing]));
  };

/** The level each page is held to, and its removal as the member is erased. */
export function createProfileLevels(pool: Pool): Pick<
  AuthzFacts,
  "readingNow" | "recordProfileVisibility" | "forgetMember"
> & {
  /** Whether a level read at `readAt` is still theirs: no erasure is on record, and none ended since. */
  stillStands(did: Did, readAt: ReadAt): Promise<boolean>;
} {
  return {
    async readingNow() {
      const [row] = (await pool`SELECT clock_timestamp()::text AS now`) as { now: ReadAt }[];
      if (row === undefined) throw new Error("postgres: no time");
      return row.now;
    },
    /**
     * Writes nothing for an erased member. As one comes back their row is made again with the moment (erased-members.ts),
     * so a level read before it is refused however late it arrives.
     */
    async recordProfileVisibility(did, visibility, readAt) {
      const [row] = (await pool`
        WITH erased AS (SELECT did FROM app.erased_member WHERE did = ${did}),
        written AS (
          INSERT INTO app.profile_level AS l (did, visibility, verified)
          SELECT ${did}::text, ${visibility}::text, true WHERE NOT EXISTS (SELECT 1 FROM erased)
          ON CONFLICT (did) DO UPDATE SET visibility = excluded.visibility, verified = true
            WHERE l.not_before <= ${readAt}::timestamptz
          RETURNING did)
        SELECT EXISTS (SELECT 1 FROM written) OR EXISTS (SELECT 1 FROM erased) AS settled`) as { settled: boolean }[];
      if (row?.settled !== true) throw new Error("profile level: read before the member came back");
    },
    async stillStands(did, readAt) {
      const [row] = (await pool`
        SELECT NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
           AND NOT EXISTS (SELECT 1 FROM app.profile_level WHERE did = ${did} AND not_before > ${readAt}::timestamptz)
            AS stands`) as { stands: boolean }[];
      return row?.stands === true;
    },
    /** Only while the erasure is on record: once they are back, their row is the new account's. */
    async forgetMember(did) {
      await pool`
        DELETE FROM app.profile_level
         WHERE did = ${did} AND EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})`;
    },
  };
}

export type LevelCounts = { readonly verified: number; readonly unverified: number; readonly missing: number };

/** How many members' levels their page record confirmed, how many it has not yet, and how many have none. */
export async function countProfileLevels(pool: Pool): Promise<LevelCounts> {
  const [row] = (await pool`
    SELECT count(*) FILTER (WHERE l.verified)::int AS verified,
           count(*) FILTER (WHERE NOT l.verified)::int AS unverified,
           count(*) FILTER (WHERE l.did IS NULL)::int AS missing
      FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
     WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)`) as LevelCounts[];
  if (row === undefined) throw new Error("postgres: no count");
  return row;
}
