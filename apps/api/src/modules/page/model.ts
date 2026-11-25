// The page routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

/** The levels sh.unset.actor.page `visibility` knows (packages/lexicons/lexicons/sh/unset/actor/page.json). */
const Level = t.Union([t.Literal("public"), t.Literal("signed-in"), t.Literal("owner-only")]);

/** Who sees the caller's profile, as their main page chooses it. */
export const PageBody = closed({ visibility: Level });
export const PageEditBody = closed({ visibility: Level });

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const PageRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const ReadFailed = Problem(502, ["failed"]);
export const BadBody = Problem(400, ["invalid_request"]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["record_invalid", "failed"]);
