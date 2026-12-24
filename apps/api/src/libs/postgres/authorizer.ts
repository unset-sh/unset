// The Authorizer port (shared/authz) decided from Postgres, as `backend`. Each decision reads the facts where they are
// kept: app.member (Better Auth's accounts) says who owns a profile and an account, app.erased_member whose are gone,
// app.erasure_pending whose are going, appview.account whose the host of their account serves, app.plugin_installation what a plugin may do, and app.profile_level who sees a page. Only the level is written for
// this: the choice itself is a record on the member's PDS. A fact that is missing denies; a read that fails or takes
// too long is `unavailable`. Nothing here opens a page to followers, friends or chosen people: their spaces do.
// Raw SQL, since one statement answers from several tables, through `compile`, so that a slow one is cancelled.
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import type {
  AuthzFacts,
  Authorizer,
  Principal,
  ProfileVisibility,
  ReadAt,
  Resource,
  Resources,
} from "../../shared/authz/index.ts";
import type { Standing } from "../../shared/authz/public-page.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { compile, createDb } from "@unset-sh/db";
import { sql } from "drizzle-orm";
import { authzLevel, MAIN_PAGE, narrows, PAGE_COLLECTION, readVisibility } from "../../shared/documents/visibility.ts";
import { UNREAD } from "./page-changes.ts";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

/** A decision that takes longer is `unavailable`. Well under the role's own statement timeout of 2 seconds. */
const TIMEOUT_MS = 500;

type Facts = {
  readonly owned: boolean;
  /** They deleted their account; signed up again, they have not agreed to the terms, so only the account is theirs. */
  readonly erased: boolean;
  /** Their erasure began and has not ended: what is left of them is theirs alone, to finish it or to sign in and stay. */
  readonly erasing: boolean;
  /** The host of their account reports it inactive: deactivated, suspended or taken down. */
  readonly inactive: boolean;
  /** The same of the member who asks, or theirs is erased or being erased; signed in again, until they agree to the terms. */
  readonly askerOutside: boolean;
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
}): Authorizer {
  const db = createDb(pool);
  /**
   * One statement, so one snapshot: an erasure or a withdrawal is seen whole or not at all. `owned` and `erased` are what
   * closes everything of a member's, and `level` the one that says who else reads their page: a further reason to close
   * an account, or a restriction not yet carried out, joins the query there.
   */
  const read = async (
    owner: string,
    asker: string | null,
    plugin: string | null,
    operation: string | null,
  ): Promise<Facts> => {
    const [row] = await untilAbort(
      compile<Facts[]>(
        pool,
        db.execute(sql`
        SELECT EXISTS (SELECT 1 FROM app.member WHERE did = ${owner}) AS owned,
          EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${owner}) AS erased,
          EXISTS (SELECT 1 FROM app.erasure_pending WHERE did = ${owner}) AS erasing,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${owner} AND NOT active) AS inactive,
          EXISTS (SELECT 1 FROM appview.account WHERE did = ${asker}::text AND NOT active)
            OR EXISTS (SELECT 1 FROM app.account_leaving WHERE did = ${asker}::text) AS "askerOutside",
          l.visibility AS level, coalesce(l.verified, false) AS verified,
          EXISTS (SELECT 1 FROM app.plugin_installation
             WHERE did = ${owner} AND plugin = ${plugin}::text AND enabled
               AND operations @> to_jsonb(${operation}::text)) AS granted
          FROM (VALUES (1)) AS one LEFT JOIN app.profile_level l ON l.did = ${owner}`),
      ),
      AbortSignal.timeout(timeoutMs),
    );
    if (row === undefined) throw new Error("postgres: no answer");
    return row;
  };

  return {
    async may(principal, action, resource) {
      const { owner, plugin } = partsOf(resource);
      if (owner === null) return "deny";
      const operation =
        resource.kind === "installation" ? (OPERATION_NAMES.find((name) => grantOf(name) === action) ?? null) : null;
      try {
        const { verified, level, ...facts } = await read(
          owner,
          principal.kind === "member" ? principal.did : null,
          plugin,
          operation,
        );
        const held = { ...facts, level: verified ? level : null };
        return allowed(principal, action, resource.kind, owner, held) ? "allow" : "deny";
      } catch {
        // The line says only that it happened; a driver's message can quote the DID.
        log.logError(new Error("postgres: no decision"));
        return "unavailable";
      }
    },
  };
}

/** Whose resource it is, and which plugin's for an installation (`<DID>/<plugin>`). A null owner is no member's DID. */
function partsOf({ kind, id }: Resource): { owner: string | null; plugin: string | null } {
  if (kind !== "installation") return { owner: parseDid(id), plugin: null };
  const slash = id.lastIndexOf("/");
  return { owner: parseDid(id.slice(0, Math.max(slash, 0))), plugin: id.slice(slash + 1) };
}

/** The actions an owner has on their account and their profile. An action that is not named here is nobody's. */
const OWNER_ACTIONS: {
  readonly [K in "account" | "profile"]: Readonly<Record<Resources[K]["actions"], true>>;
} = {
  account: {
    manage_security: true,
    read_notifications: true,
    manage_notifications: true,
    delete: true,
    export: true,
  },
  profile: { read: true, read_signed_in: true, update: true },
};

/**
 * The rules, in order: what nobody owns is closed to all, and so is everything but the account of someone who has not
 * agreed to the terms since they deleted theirs; what is being erased is closed to everyone but its owner, their
 * plugins included, then the owner's own, then the page's level. A member whose account is inactive keeps their account
 * and the sight of their own page: nothing is saved, no plugin may do anything for them, nobody else reads it, and they read others' as a
 * visitor does, and so does whoever deleted their account and has not agreed to the terms again.
 */
function allowed(
  principal: Principal,
  action: string,
  kind: Resource["kind"],
  owner: string,
  facts: Omit<Facts, "verified">,
): boolean {
  if (!facts.owned || (facts.erased && (kind !== "account" || facts.erasing))) return false;
  const isOwner = principal.kind === "member" && principal.did === owner;
  if ((facts.erasing || facts.inactive) && (!isOwner || kind === "installation")) return false;
  switch (kind) {
    case "account":
      return isOwner && Object.hasOwn(OWNER_ACTIONS.account, action);
    case "installation":
      return isOwner && facts.granted;
    case "profile": {
      if (isOwner) return Object.hasOwn(OWNER_ACTIONS.profile, action) && !(facts.inactive && action === "update");
      const asMember = principal.kind === "member" && !facts.askerOutside;
      const toMembers = asMember && (facts.level === "public" || facts.level === "signed-in");
      if (action === "read") return facts.level === "public" || toMembers;
      return action === "read_signed_in" && toMembers;
    }
    default:
      return false;
  }
}

/**
 * The standing of `o.did` for shared/authz/public-page.ts. An inactive member is `inactive` also when their page is
 * closed for another reason: both keep the page from others, and only this one says how they read.
 */
export const STANDING = sql`
          CASE
            WHEN EXISTS (SELECT 1 FROM app.member WHERE did = o.did)
              AND EXISTS (SELECT 1 FROM appview.account WHERE did = o.did AND NOT active) THEN 'inactive'
            WHEN EXISTS (SELECT 1 FROM app.account_leaving WHERE did = o.did) THEN 'leaving'
            WHEN EXISTS (SELECT 1 FROM app.profile_level
              WHERE did = o.did AND NOT verified AND read_at > '-infinity') THEN 'closed'
            WHEN EXISTS (SELECT 1 FROM app.member WHERE did = o.did)
              THEN CASE WHEN EXISTS (SELECT 1 FROM appview.account WHERE did = o.did AND NOT active)
                THEN 'inactive' ELSE 'member' END
            WHEN EXISTS (SELECT 1 FROM app.profile_level WHERE did = o.did) THEN 'closed'
            ELSE 'outsider'
          END`;

/** Each owner's standing, in one statement. */
export const createStandings =
  (pool: Pool, timeoutMs = TIMEOUT_MS) =>
  async (owners: readonly Did[]): Promise<ReadonlyMap<Did, Standing>> => {
    const db = createDb(pool);
    const rows = await untilAbort(
      compile<{ did: Did; standing: Standing }[]>(
        pool,
        db.execute(sql`
        SELECT o.did,
          ${STANDING} AS standing
        FROM jsonb_array_elements_text(${JSON.stringify(owners)}::text::jsonb) AS o (did)`),
      ),
      AbortSignal.timeout(timeoutMs),
    );
    return new Map(rows.map(({ did, standing }) => [did, standing]));
  };

const LEVELS = ["public", "signed-in", "owner-only"] as const satisfies readonly ProfileVisibility[];

/** What an erased member's level says in place of when it was read. */
export const ERASED = "erased";
/** A level as it is held, with what tells it from any other: when it was read, or ERASED. */
export type HeldLevel = { readonly visibility: ProfileVisibility; readonly from: string };

/** The level each page is held to, and its removal as the member is erased. */
export function createProfileLevels(pool: Pool): Pick<AuthzFacts, "readingNow" | "newestRevision" | "forgetMember"> & {
  /** Holds the page to `visibility` unless a level read later is held already, or the member is erased. */
  record(did: Did, visibility: ProfileVisibility, readAt: ReadAt): Promise<void>;
  /**
   * What the page is held to now: the owner's alone while the member is erased or the level is not verified, null when
   * no level was ever read.
   */
  held(did: Did): Promise<HeldLevel | null>;
  /** See `narrowProfileVisibility` in shared/authz. */
  narrow(did: Did, visibility: ProfileVisibility): Promise<boolean>;
  /**
   * Holds the page to the level the index has of it, when that is for fewer people than the recorded one. For a page its
   * PDS does not give. What the index has can be of another time, or of another history of the repo, so it opens
   * nothing. The level keeps the time it was read at, since the page was not: its day unread goes on. The caller holds
   * the page's lock.
   */
  closeAsIndexed(did: Did): Promise<void>;
  /**
   * Holds a member's page to its owner until its record is read again, unless it was read within a day. Answers whether
   * it did, so false for a page that is closed already.
   */
  closeUnread(did: Did): Promise<boolean>;
} {
  const db = createDb(pool);
  const narrow = async (did: Did, visibility: ProfileVisibility): Promise<boolean> => {
    const noNarrower = LEVELS.filter((level) => !narrows(visibility, level));
    const rows = await db.execute(sql`
      UPDATE app.profile_level SET visibility = ${visibility}
       WHERE did = ${did} AND verified AND visibility = ANY(${sql.param(noNarrower)}::text[])
      RETURNING did`);
    return rows.length > 0;
  };
  return {
    async readingNow() {
      const [row] = await db.execute<{ now: ReadAt }>(sql`SELECT clock_timestamp()::text AS now`);
      if (row === undefined) throw new Error("postgres: no time");
      return row.now;
    },
    /**
     * The later read wins, however late the other arrives; the same one may be written again. As an erased member comes
     * back their row is made again with that moment (migration agreed_comes_back), so a level read before it is refused too.
     */
    async record(did, visibility, readAt) {
      await db.execute(sql`
        INSERT INTO app.profile_level AS l (did, visibility, verified, read_at)
        SELECT ${did}::text, ${visibility}::text, true, ${readAt}::timestamptz
         WHERE app.hold_account(${did}) <> 'gone'
        ON CONFLICT (did) DO UPDATE SET visibility = excluded.visibility, verified = true, read_at = excluded.read_at
          WHERE l.read_at <= excluded.read_at`);
    },
    async held(did) {
      const [row] = await db.execute<HeldLevel>(sql`
        SELECT CASE WHEN e.did IS NULL AND l.verified THEN l.visibility ELSE 'owner-only' END AS visibility,
               CASE WHEN e.did IS NULL THEN l.read_at::text ELSE ${ERASED}::text END AS "from"
          FROM (VALUES (${did}::text)) AS one (did)
          LEFT JOIN app.erased_member e ON e.did = one.did
          LEFT JOIN app.profile_level l ON l.did = one.did AND l.read_at > '-infinity'
         WHERE e.did IS NOT NULL OR l.did IS NOT NULL`);
      return row ?? null;
    },
    async closeAsIndexed(did) {
      const [row] = await db.execute<{ page: unknown }>(sql`
        SELECT value AS page FROM appview.record
         WHERE did = ${did} AND collection = ${PAGE_COLLECTION} AND rkey = ${MAIN_PAGE}`);
      if (row !== undefined) await narrow(did, authzLevel(readVisibility(row.page)));
    },
    narrow,
    async newestRevision(did) {
      const [row] = await db.execute<{ rev: string | null }>(sql`
        SELECT greatest((SELECT max(rev) FROM appview.record WHERE did = ${did}),
                        (SELECT rev FROM appview.deletion WHERE did = ${did})) AS rev`);
      if (row === undefined) throw new Error("postgres: no revision");
      return row.rev;
    },
    async closeUnread(did) {
      const rows = await db.execute(sql`
        INSERT INTO app.profile_level AS l (did, visibility, verified, read_at)
        SELECT did, 'owner-only', false, clock_timestamp() FROM app.member
         WHERE did = ${did} AND app.hold_account(${did}) <> 'gone'
        ON CONFLICT (did) DO UPDATE
          SET visibility = excluded.visibility, verified = excluded.verified, read_at = excluded.read_at
          WHERE (l.verified OR l.read_at = '-infinity') AND l.read_at < excluded.read_at - ${UNREAD}::interval
        RETURNING did`);
      return rows.length > 0;
    },
    /** Only while the erasure is on record: once they are back, their row is the new account's. */
    async forgetMember(did) {
      await db.execute(sql`
        DELETE FROM app.profile_level
         WHERE did = ${did} AND EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})`);
    },
  };
}

export type LevelCounts = {
  readonly verified: number;
  readonly unverified: number;
  readonly missing: number;
  readonly unindexed: number;
};

/** How many members' levels their page record confirmed, how many it has not yet, how many have none, and whose page the index does not have. */
export async function countProfileLevels(pool: Pool): Promise<LevelCounts> {
  const db = createDb(pool);
  const [row] = await db.execute<LevelCounts>(sql`
    SELECT count(*) FILTER (WHERE l.verified)::int AS verified,
           count(*) FILTER (WHERE NOT l.verified)::int AS unverified,
           count(*) FILTER (WHERE l.did IS NULL)::int AS missing,
           count(*) FILTER (WHERE r.did IS NULL)::int AS unindexed
      FROM app.member m LEFT JOIN app.profile_level l ON l.did = m.did
      LEFT JOIN appview.record r ON r.did = m.did AND r.collection = ${PAGE_COLLECTION} AND r.rkey = ${MAIN_PAGE}
       AND NOT r.unconfirmed
     WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = m.did)`);
  if (row === undefined) throw new Error("postgres: no count");
  return row;
}
