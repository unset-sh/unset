// The profile routes' request and response schemas.
import { t } from "elysia";
import {
  CONTACT_PRESETS,
  FRAMED_SURFACES,
  LINK_ICONS,
  LINKS_SHOW,
  PICTURES_SHOW,
  PROJECTS_SHOW,
  SURFACES,
} from "../../domains/profile/card-kinds.ts";
import { FieldProblem, Problem } from "../../server/problem.ts";
import { closed, Layout } from "../../server/schema.ts";

/** The path's actor: a DID (at most 2048 characters) or a handle (at most 253). */
export const ActorParam = closed({ actor: t.String({ minLength: 1, maxLength: 2048 }) });
/** The owner's "Preview as": the page as that audience reads it. Ignored for anyone but the owner. */
export const PreviewQuery = t.Object({
  as: t.Optional(t.UnionEnum(["public", "followers", "friends", "chosen", "me"])),
});

/** A profile as web sees it: the DID, the handle only when it verifies both ways, each field when set. */
export const ProfileBody = closed({
  did: t.String({ minLength: 1 }),
  handle: t.Optional(t.String({ minLength: 1 })),
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
  /** The CID of the picture the member chose; absent shows their generated avatar. */
  avatar: t.Optional(t.String({ minLength: 1 })),
});
/**
 * Lexicon limits for the card bodies (lexicons/sh/unset/card/*.json, embed/defs.json). A lexicon
 * maxLength counts UTF-8 bytes, never fewer than UTF-16 code units, so it bounds a string's length here too.
 */
const Uri = t.String({ minLength: 1, maxLength: 2000 });
const Crop = closed({
  aspect: t.UnionEnum(["1:1", "2:1", "1:2"]),
  x: t.Integer({ minimum: 0, maximum: 9999 }),
  y: t.Integer({ minimum: 0, maximum: 9999 }),
  width: t.Integer({ minimum: 1, maximum: 10000 }),
  height: t.Integer({ minimum: 1, maximum: 10000 }),
});
/** One use of a library image (sh.unset.embed.defs#imageRef): the strong ref, alt text and a crop. No image URL yet. */
const ImageUse = closed({
  image: closed({ uri: t.String({ minLength: 1, maxLength: 8192 }), cid: t.String({ minLength: 1, maxLength: 256 }) }),
  alt: t.String({ maxLength: 6000 }),
  crop: t.Optional(Crop),
});
/**
 * A content write's image use (src/modules/page/model.ts): a library image, or a draft from `POST /me/images`, by its
 * id, that the save publishes to the member's PDS as a library image.
 */
export const ImageWrite = t.Union([
  ImageUse,
  closed({ draft: t.String({ format: "uuid" }), alt: t.String({ maxLength: 6000 }), crop: t.Optional(Crop) }),
]);
/** The image use schemas a card body takes: ImageUse to read, ImageWrite in a content write. */
type ImageSchema = typeof ImageUse | typeof ImageWrite;
const Images = t.Array(ImageUse, { maxItems: 100 });
const Surface = t.Optional(t.UnionEnum(SURFACES));
/** Pictures, code and embeds are never filled: a filled, absent or unknown surface arrives as outlined. */
const FramedSurface = t.UnionEnum(FRAMED_SURFACES);

/**
 * A links card's body (sh.unset.card.links) without its surface; `least` items at least. The owner's content write
 * (src/modules/page/model.ts) takes it too.
 */
export const linksFields = (least: number) => ({
  title: t.Optional(t.String({ maxLength: 1000 })),
  show: t.Optional(t.UnionEnum(LINKS_SHOW)),
  items: t.Array(
    closed({
      uri: Uri,
      label: t.Optional(t.String({ maxLength: 1000 })),
      description: t.Optional(t.String({ maxLength: 2000 })),
      icon: t.Optional(t.UnionEnum(LINK_ICONS)),
    }),
    { minItems: least, maxItems: 20 },
  ),
});
/** A contact card's body (sh.unset.card.contact) without its surface, as `linksFields` is. */
export const contactFields = {
  heading: t.Optional(t.String({ maxLength: 1200 })),
  text: t.Optional(t.String({ maxLength: 4000 })),
  buttons: t.Array(
    t.Union([
      closed({
        type: t.Literal("link"),
        uri: Uri,
        preset: t.Optional(t.UnionEnum(CONTACT_PRESETS)),
        label: t.Optional(t.String({ maxLength: 400 })),
      }),
      closed({
        type: t.Literal("email"),
        address: t.String({ maxLength: 254 }),
        label: t.Optional(t.String({ maxLength: 400 })),
      }),
    ]),
    { maxItems: 5 },
  ),
};

/**
 * A pictures card's body (sh.unset.card.pictures) without its surface, as `linksFields` is; `use` is each image use's
 * schema, ImageWrite in a content write.
 */
export const picturesFields = <U extends ImageSchema = typeof ImageUse>(least: number, use: U = ImageUse as U) => ({
  images: t.Array(use, { minItems: least, maxItems: 100 }),
  show: t.Optional(t.UnionEnum(PICTURES_SHOW)),
});
/** A code card's body (sh.unset.card.code) without its surface, as `linksFields` is. */
export const codeFields = (least: number) => ({
  fileName: t.Optional(t.String({ maxLength: 400 })),
  language: t.Optional(t.String({ maxLength: 32 })),
  text: t.String({ minLength: least, maxLength: 40_000 }),
});
/** A projects card's body (sh.unset.card.projects) without its surface, as `picturesFields` is. */
export const projectsFields = <U extends ImageSchema = typeof ImageUse>(least: number, use: U = ImageUse as U) => ({
  title: t.Optional(t.String({ maxLength: 1000 })),
  show: t.Optional(t.UnionEnum(PROJECTS_SHOW)),
  items: t.Array(
    closed({
      title: t.String({ maxLength: 1200 }),
      tag: t.Optional(t.String({ maxLength: 400 })),
      description: t.Optional(t.String({ maxLength: 3000 })),
      uri: t.Optional(Uri),
      image: t.Optional(use),
    }),
    { minItems: least, maxItems: 15 },
  ),
});
/** A skills card's body (sh.unset.card.skills) without its surface, as `linksFields` is. */
export const skillsFields = (least: number) => ({
  items: t.Array(t.String({ maxLength: 400 }), { minItems: least, maxItems: 30 }),
});
/** An article card's body (sh.unset.card.article) without its surface; `use` as in `picturesFields`. */
export const articleFields = <U extends ImageSchema = typeof ImageUse>(use: U = ImageUse as U) => ({
  uri: Uri,
  title: t.String({ maxLength: 2000 }),
  description: t.Optional(t.String({ maxLength: 3000 })),
  cover: t.Optional(use),
  publishedAt: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
});

/** An embed card's body (sh.unset.card.embed) without its surface. */
export const embedFields = {
  uri: Uri,
  title: t.Optional(t.String({ maxLength: 2000 })),
};

/**
 * One card as a reader shows it, by `kind` (the content's lexicon type, named for web), with `placed`'s fields on
 * every kind: the layout on a public page, and the record key and CID too for the owner (src/modules/page/model.ts).
 * A kind this version does not know is not sent here. A card with nothing to show is not sent to a reader; the owner's
 * editor gets it (`keepEmpty`), so its lists and text may be empty there. Links are http or https only; email
 * addresses are as published, for the reader to check before building a mailto link.
 */
export const cardSchema = <P extends Parameters<typeof t.Object>[0]>(
  placed: P,
  { keepEmpty }: { readonly keepEmpty: boolean },
) => {
  const least = keepEmpty ? 0 : 1;
  return t.Union([
    closed({
      kind: t.Literal("text"),
      ...placed,
      surface: Surface,
      text: t.String({ minLength: least, maxLength: 80_000 }),
      images: t.Optional(Images),
    }),
    closed({ kind: t.Literal("pictures"), ...placed, surface: FramedSurface, ...picturesFields(least) }),
    closed({ kind: t.Literal("links"), ...placed, surface: Surface, ...linksFields(least) }),
    closed({ kind: t.Literal("contact"), ...placed, surface: Surface, ...contactFields }),
    closed({ kind: t.Literal("code"), ...placed, surface: FramedSurface, ...codeFields(least) }),
    closed({ kind: t.Literal("projects"), ...placed, surface: Surface, ...projectsFields(least) }),
    closed({ kind: t.Literal("skills"), ...placed, surface: Surface, ...skillsFields(least) }),
    closed({ kind: t.Literal("article"), ...placed, surface: Surface, ...articleFields() }),
    closed({ kind: t.Literal("embed"), ...placed, surface: FramedSurface, ...embedFields }),
  ]);
};
const PublicCard = cardSchema({ layout: t.Optional(Layout) }, { keepEmpty: false });

/**
 * A public profile plus the cards on its main page, in page order, each with its layout there. Text is the document
 * source, not HTML.
 */
export const PublicProfileBody = closed({
  did: t.String({ minLength: 1 }),
  handle: t.String({ minLength: 1 }),
  displayName: t.Optional(t.String({ minLength: 1 })),
  description: t.Optional(t.String({ minLength: 1 })),
  avatar: t.Optional(t.String({ minLength: 1 })),
  /** Private cards come after the public ones, so a full page of each can be shown. */
  cards: t.Array(PublicCard, { maxItems: 200 }),
  /** The member keeps their page from this caller: the name, avatar and description show, and no cards. */
  restricted: t.Optional(t.Literal(true)),
  /**
   * How the page meets search (domains/profile/discoverability.ts `searchPresence`): `indexable` only for a public page
   * whose member let search engines list it, and the member's search title and description once they opted into
   * search engines or AI search. A read of the choices that fails answers not indexable and no override.
   */
  search: closed({
    indexable: t.Boolean(),
    title: t.Optional(t.String({ minLength: 1, maxLength: 280 })),
    description: t.Optional(t.String({ minLength: 1, maxLength: 800 })),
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
    /** A picture draft from `POST /me/images` to show as the avatar, or null to go back to the generated one. */
    avatar: t.Optional(t.Nullable(t.String({ format: "uuid" }))),
  },
  { minProperties: 1 },
);

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const ProfileRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable", "drafts_unavailable"]),
} as const;
export const ReadFailed = Problem(502, ["failed"]);
/** A public profile was not found, or the lookup could not be completed. */
export const PublicMissing = Problem(404, ["not_found"]);
export const PublicUnavailable = Problem(503, ["pds_unreachable", "authorization_unavailable"]);
/** A field the edit names was refused, and `field` says which; or the body did not parse as JSON. */
export const EditRefused = t.Union([
  FieldProblem(400, ["text_invalid", "text_too_long"], ["displayName", "description"]),
  FieldProblem(400, ["image_draft_missing", "image_too_large"], ["avatar"]),
  Problem(400, ["invalid_request"]),
]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["record_invalid", "failed"]);
