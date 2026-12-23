// The profile routes' request and response schemas.
import { t } from "elysia";
import { FieldProblem, Problem } from "../../shared/http/problem.ts";
import { cardSchema } from "../../shared/http/card-schema.ts";
import { CidOrNew } from "../../shared/http/document-schema.ts";
import { closed, HandleNames, Layout, Style } from "../../shared/http/schema.ts";

/** The path's actor: a DID (at most 2048 characters) or a handle (at most 253). */
export const ActorParam = closed({
  actor: t.String({ minLength: 1, maxLength: 2048 }),
});
/** The owner's "Preview as": the page as that audience reads it. Ignored for anyone but the owner. */
export const PreviewQuery = t.Object({
  as: t.Optional(t.UnionEnum(["public", "followers", "friends", "chosen", "me"])),
});

/** A profile as web sees it: the DID, the handle only when it verifies both ways, each field when set. */
export const ProfileBody = closed({
  did: t.String({ minLength: 1 }),
  /** The version of the profile record: its CID, empty while there is no record. */
  cid: CidOrNew,
  handle: t.Optional(t.String({ minLength: 1 })),
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
  /** The CID of the picture the member chose; absent shows their generated avatar. */
  avatar: t.Optional(t.String({ minLength: 1 })),
});
const PublicCard = cardSchema(
  {
    layout: t.Optional(Layout),
    /** A public card's record key (at://<did>/sh.unset.card/<rkey>), to bookmark it; no other card has one. */
    rkey: t.Optional(t.String({ pattern: "^[A-Za-z0-9._:~-]{1,512}$" })),
    /** To bookmark a card shared with followers, friends or chosen people: its address in that audience's space. */
    address: t.Optional(t.String({ pattern: "^at:space/did:" })),
  },
  { keepEmpty: false },
);

/**
 * A public profile plus the cards on its main page, in page order, each with its layout there. Text is the document
 * source, not HTML.
 */
export const PublicProfileBody = closed({
  did: t.String({ minLength: 1 }),
  /** `handle` is `handle.invalid` when it does not verify; absent when it could not be checked. */
  ...HandleNames,
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
  avatar: t.Optional(t.String({ minLength: 1 })),
  /** Private cards come after the public ones, so a full page of each can be shown. */
  cards: t.Array(PublicCard, { maxItems: 200 }),
  /** The member keeps their page from this caller: the name, avatar and description show, and no cards. */
  restricted: t.Optional(t.Literal(true)),
  /** The page's address in its audience's space, when it is for followers, friends or chosen people this caller is of. */
  address: t.Optional(t.String({ pattern: "^at:space/did:" })),
  /**
   * The page is private for now: its member has not published it (no page yet, or one kept for themselves alone).
   * Others see only the name, avatar and description; the member sees their cards and a way to publish.
   */
  unpublished: t.Optional(t.Literal(true)),
  /** Only for the member themself: how many cards their page lists that are not there or cannot be made out. */
  leftOut: t.Optional(t.Integer({ minimum: 1 })),
  /** The member is new, still under the new-account limits (GET /me/trust); shown beside their name. */
  newMember: t.Optional(t.Literal(true)),
  /**
   * How the page meets search (modules/profile/discoverability/discoverability.ts `searchPresence`): `indexable` only for a public page
   * whose member let search engines list it, and the member's search title and description once they opted into
   * search engines or AI search. A read of the choices that fails answers not indexable and no override.
   */
  search: closed({
    indexable: t.Boolean(),
    title: t.Optional(t.String({ minLength: 1, maxLength: 280 })),
    description: t.Optional(t.String({ minLength: 1, maxLength: 800 })),
  }),
  /** The member's look (docs/protocol/style.md), public whatever the page's visibility; the default when unread. */
  style: Style,
});
/**
 * The fields an edit changes, at least one. The lexicon's byte limits bound the code units too
 * (sh.unset.actor.profile: displayName 640, description 2560); the grapheme and byte limits are the domain's to check.
 */
export const ProfileEditBody = closed(
  {
    /** The version the edit was chosen over, as the profile's own read answered it. */
    cid: CidOrNew,
    displayName: t.Optional(t.String({ maxLength: 640 })),
    description: t.Optional(t.String({ maxLength: 2560 })),
    /** A picture draft from `POST /me/images` to show as the avatar, or null to go back to the generated one. */
    avatar: t.Optional(t.Nullable(t.String({ format: "uuid" }))),
  },
  { minProperties: 2 },
);

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const ProfileRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "busy", "pds_unreachable", "drafts_unavailable"]),
} as const;
export const ReadFailed = Problem(502, ["failed"]);
/** A public profile was not found, or the lookup could not be completed. */
export const PublicMissing = Problem(404, ["not_found"]);
export const PublicUnavailable = Problem(503, ["pds_unreachable", "authorization_unavailable"]);
/** A field the edit names was refused, and `field` says which; or the body did not parse as JSON. */
export const EditRefused = t.Union([
  FieldProblem(400, ["text_invalid", "text_too_long", "name_reserved"], ["displayName", "description"]),
  FieldProblem(400, ["image_draft_missing", "image_too_large"], ["avatar"]),
  Problem(400, ["invalid_request", "content_refused"]),
]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["failed"]);
