// The Authorizer port (domains/authz) decided from Postgres, as `backend`. Each decision reads the facts where they are
// kept: app.member (Better Auth's accounts) says who owns a profile and an account, app.erased_member whose are gone,
// app.plugin_installation what a plugin may do, and app.profile_level who sees a page. Only the level is written for
// this: the choice itself is a record on the member's PDS. A fact that is missing denies; a read that fails or takes
// too long is `unavailable`. Nothing here opens a page to followers, friends or chosen people: their spaces do.
import { grantOf, OPERATION_NAMES } from "@unset-sh/plugin-contract";
import type { AuthzFacts, Authorizer, Principal, ProfileVisibility, Resource } from "../../domains/authz/index.ts";
import { parseDid } from "../../domains/identity/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import { ping } from "@unset-sh/db";
import type { Pool } from "./pool.ts";
import { untilAbort } from "./until-abort.ts";

/** A decision that takes longer is `unavailable`. Well under the role's own statement timeout of 2 seconds. */
const TIMEOUT_MS = 500;

type Facts = { readonly owned: boolean; readonly level: string | null; readonly granted: boolean };

export function createPostgresAuthorizer({
  pool,
  log,
  timeoutMs = TIMEOUT_MS,
}: {
  readonly pool: Pool;
  readonly log: Logger;
  readonly timeoutMs?: number;
}): Authorizer {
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
          (SELECT visibility FROM app.profile_level WHERE did = ${owner}) AS level,
          EXISTS (SELECT 1 FROM app.plugin_installation
             WHERE did = ${owner} AND plugin = ${plugin}::text AND enabled
               AND operations @> to_jsonb(${operation}::text)) AS granted`,
      AbortSignal.timeout(timeoutMs),
    )) as Facts[];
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
        return allowed(principal, action, resource.kind, owner, await read(owner, plugin, operation))
          ? "allow"
          : "deny";
      } catch {
        // The line says only that it happened; a driver's message can quote the DID.
        log.logError(new Error("postgres: no decision"));
        return "unavailable";
      }
    },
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
function allowed(principal: Principal, action: string, kind: Resource["kind"], owner: string, facts: Facts): boolean {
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

/** The level each page is held to, and its removal as the member is erased. */
export function createProfileLevels(pool: Pool): Pick<AuthzFacts, "recordProfileVisibility" | "forgetMember"> {
  return {
    /** Writes nothing for an erased member. One that slips in beside the erasure is never read, and goes as they return. */
    async recordProfileVisibility(did, visibility: ProfileVisibility) {
      await pool`
        INSERT INTO app.profile_level (did, visibility)
        SELECT ${did}::text, ${visibility}::text WHERE NOT EXISTS (SELECT 1 FROM app.erased_member WHERE did = ${did})
        ON CONFLICT (did) DO UPDATE SET visibility = excluded.visibility, updated_at = now()`;
    },
    async forgetMember(did) {
      await pool`DELETE FROM app.profile_level WHERE did = ${did}`;
    },
  };
}
