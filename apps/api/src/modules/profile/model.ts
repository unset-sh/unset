// The profile routes' request and response schemas.
import { t } from "elysia";
import { FieldProblem, Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

/** sh.unset.actor.page#gridPlace: a card's cell on the page's grid. Clamping and overlaps are the reader's. */
const Layout = closed({
  x: t.Integer({ minimum: 0 }),
  y: t.Integer({ minimum: 0 }),
  w: t.Integer({ minimum: 1 }),
  h: t.Integer({ minimum: 1 }),
});

/** The path's actor: a DID (at most 2048 characters) or a handle (at most 253). */
export const ActorParam = closed({ actor: t.String({ minLength: 1, maxLength: 2048 }) });

/** A profile as web sees it: the DID, the handle only when it verifies both ways, each field when set. */
export const ProfileBody = closed({
  did: t.String({ minLength: 1 }),
  handle: t.Optional(t.String({ minLength: 1 })),
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
});
/**
 * A public profile plus the markdown cards on its main page, each with its layout there. The text is the document
 * source, not HTML.
 */
export const PublicProfileBody = closed({
  did: t.String({ minLength: 1 }),
  handle: t.String({ minLength: 1 }),
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
  documents: t.Array(closed({ text: t.String({ minLength: 1, maxLength: 80_000 }), layout: t.Optional(Layout) }), {
    maxItems: 100,
  }),
});
/**
 * The fields an edit changes, at least one. The lexicon's byte limits bound the code units too
 * (sh.unset.actor.profile: displayName 640, description 2560); the grapheme and byte limits are the domain's to check.
 */
export const ProfileEditBody = closed(
  {
    displayName: t.Optional(t.String({ maxLength: 640 })),
    description: t.Optional(t.String({ maxLength: 2560 })),
  },
  { minProperties: 1 },
);

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const ProfileRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable"]),
} as const;
export const ReadFailed = Problem(502, ["failed"]);
/** A public profile was not found, or the lookup could not be completed. */
export const PublicMissing = Problem(404, ["not_found"]);
export const PublicUnavailable = Problem(503, ["pds_unreachable"]);
/** A field the edit names was refused, and `field` says which; or the body did not parse as JSON. */
export const EditRefused = t.Union([
  FieldProblem(400, ["text_invalid", "text_too_long"], ["displayName", "description"]),
  Problem(400, ["invalid_request"]),
]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["record_invalid", "failed"]);
