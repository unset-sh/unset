// The profile routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

/** A profile as web sees it: the DID, the handle only when it verifies both ways, the display name when set. */
export const ProfileBody = closed({
  did: t.String({ minLength: 1 }),
  handle: t.Optional(t.String({ minLength: 1 })),
  displayName: t.Optional(t.String({ minLength: 1 })),
});
/** The lexicon's byte limit bounds the code units too; the grapheme and byte limits are the domain's to check. */
export const DisplayNameBody = closed({ displayName: t.String({ maxLength: 640 }) });

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const ProfileRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const ReadFailed = Problem(502, ["failed"]);
export const NameRefused = Problem(400, ["name_invalid", "name_too_long", "invalid_request"]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["record_invalid", "failed"]);
