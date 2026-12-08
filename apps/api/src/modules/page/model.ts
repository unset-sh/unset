// The page routes' request and response schemas.
import { t } from "elysia";
import { SURFACES } from "../../domains/profile/card-kinds.ts";
import { CONTENT_FIELD } from "../../domains/profile/save-content.ts";
import { VISIBILITIES } from "../../domains/profile/visibility.ts";
import { Problem } from "../../server/problem.ts";
import { closed, Layout } from "../../server/schema.ts";
import {
  articleFields,
  cardSchema,
  codeFields,
  contactFields,
  embedFields,
  ImageWrite,
  linksFields,
  picturesFields,
  projectsFields,
  skillsFields,
} from "../../server/card-schema.ts";

/** The levels sh.unset.actor.page `visibility` knows (lexicons/sh/unset/actor/page.json), earlier ones included. */
const Level = t.UnionEnum(VISIBILITIES);

/** Who sees the caller's profile, as their main page chooses it. */
export const PageBody = closed({
  visibility: Level,
  /** Cards that could not be moved to match the new level yet (the PDS did not answer); choosing again retries. */
  unmoved: t.Optional(t.Integer({ minimum: 1 })),
  /** On a read: whether the member ever chose a level (setup asks until they have). */
  chosen: t.Optional(t.Boolean()),
});
export const PageEditBody = closed({ visibility: Level });

const Rkey = t.String({ minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9._:~-]+$" });
/** An rkey, or empty when the editor is creating a card and has no key yet. */
const RkeyOrNew = t.String({ maxLength: 512, pattern: "^[A-Za-z0-9._:~-]*$" });
const Cid = t.String({ minLength: 1, maxLength: 256 });
const CidOrNew = t.String({ maxLength: 256 });
const Index = t.Number({ minimum: 0, maximum: 99 });
/** The surfaces sh.unset.card `surface` knows, as the domain lists them. */
const Surface = t.UnionEnum(SURFACES);
const RefusalCode = t.Union([
  t.Literal("document_invalid"),
  t.Literal("image_address"),
  t.Literal("image_repeat"),
  t.Literal("document_empty"),
  t.Literal("not_listed"),
  t.Literal("page_full"),
  t.Literal("page_invalid"),
  t.Literal("card_repeated"),
  t.Literal("layout_invalid"),
  t.Literal("surface_invalid"),
  t.Literal("kind_mismatch"),
  t.Literal("uri_scheme"),
  t.Literal("email_invalid"),
  t.Literal("image_new"),
  t.Literal("image_draft_missing"),
  t.Literal("text_too_long"),
  t.Literal("list_too_long"),
  t.Literal("content_invalid"),
]);
/**
 * A path inside a content write's `content` (`title`, `items/2/uri`, `buttons/0/address`, `images/1/alt`, `cover`),
 * list positions from 0.
 */
const ContentField = t.String({ maxLength: 64, pattern: CONTENT_FIELD });
/** A draft by its place in the request; a new card's rkey stays empty. */
const DraftRef = closed({ rkey: RkeyOrNew, index: Index });

const Text = t.String({ minLength: 1, maxLength: 80_000 });
/**
 * A card's content, by `kind`, in the shape the owner's read gives it without `surface`; a markdown card keeps its
 * text edit. Lists and code text may be empty, as the read's may. Fields are bounded at the lexicon's lengths, and
 * crops at its ranges; graphemes, bytes, schemes, addresses, datetimes and images not on the card are the domain's to
 * refuse by field. An image use may name a draft (`{draft, alt, crop?}`, from `POST /me/images`), which the save
 * publishes to the member's PDS as a library image in the same commit.
 */
const Content = t.Union([
  closed({ kind: t.Literal("links"), ...linksFields(0) }),
  closed({ kind: t.Literal("contact"), ...contactFields }),
  closed({ kind: t.Literal("code"), ...codeFields(0) }),
  closed({ kind: t.Literal("skills"), ...skillsFields(0) }),
  closed({ kind: t.Literal("projects"), ...projectsFields(0, ImageWrite) }),
  closed({ kind: t.Literal("article"), ...articleFields(ImageWrite) }),
  closed({ kind: t.Literal("embed"), ...embedFields }),
  closed({ kind: t.Literal("pictures"), ...picturesFields(0, ImageWrite) }),
]);

/** What every owner card carries: its record key, the CID the editor must swap on, and its layout on the page. */
/** A card's own level; absent follows the page. A card that is not public lives in the member's personal space. */
const CardLevel = t.UnionEnum(VISIBILITIES);
/** Who sees one card from now on: its own level, or null to follow the page's. `cid` is the version the editor shows. */
export const CardVisibilityBody = closed({ cid: Cid, visibility: t.Nullable(CardLevel) });
export const CardVisibilityParams = closed({ rkey: Rkey });
/** The card where it now is: the CID a later save swaps on, and its own level. */
export const CardVisibilityAnswer = closed({ cid: Cid, visibility: t.Optional(CardLevel) });
export const CardMissing = Problem(404, ["not_found"]);

const Owned = { rkey: Rkey, cid: Cid, layout: t.Optional(Layout), visibility: t.Optional(CardLevel) };

/**
 * The caller's cards in page order, each as the public page shows it (`kind`, `surface?`, the typed body) with `Owned`.
 * A card with nothing to show is listed too, so its lists and text may be empty, and a card whose kind this version
 * does not know is `{kind: "unknown", surface?}` with no body.
 */
export const OwnedDocumentsBody = closed({
  cards: t.Array(
    t.Union([
      ...cardSchema(Owned, { keepEmpty: true }).anyOf,
      closed({ kind: t.Literal("unknown"), ...Owned, surface: t.Optional(Surface) }),
    ]),
    // The public page's 100 and the private page's 100.
    { maxItems: 200 },
  ),
});

/**
 * One Save, in the order the editor shows the cards. An empty rkey creates a markdown card; a rkey and CID replace
 * that markdown card's text and surface and place it; `layout: null` removes its layout, and an absent layout or
 * surface keeps the stored one. `delete: true` deletes the card it names, of any kind. `place: true`, with a rkey, CID
 * and an optional `layout`, only places a card of any kind: its record is not written, so a save that only moves
 * cards does not carry their content. `restyle: true`, with a rkey, CID, `surface` and an optional `layout`, places a
 * card of any kind and writes its record with only `surface` changed. `content`, with a rkey and CID, writes a card's
 * content (any kind but markdown), its other fields kept, and places it as `place` does; an optional `surface` changes
 * its surface in the same write, refused as a restyle's is, and an absent one keeps the stored surface. With an empty
 * rkey and CID it creates a card of the content's kind, its lists possibly empty, answered with its new rkey and CID.
 */
export const DocumentEditBody = closed({
  documents: t.Array(
    t.Union([
      closed({
        rkey: RkeyOrNew,
        cid: CidOrNew,
        text: Text,
        layout: t.Optional(t.Nullable(Layout)),
        surface: t.Optional(Surface),
      }),
      closed({ rkey: Rkey, cid: Cid, delete: t.Literal(true) }),
      // `restyle: true` and `place: true` are required, as `delete: true` is: Elysia removes the fields a union member
      // does not name, so an entry with no marker would also take in any edit the edit shape refuses, its text dropped.
      // Members match in order: delete wins over any other marker; content comes before restyle and place, so an entry
      // that also names either keeps its content; and restyle comes before place, so an entry that names both keeps
      // its surface. `content` is this member's marker: it is required.
      closed({
        rkey: RkeyOrNew,
        cid: CidOrNew,
        content: Content,
        surface: t.Optional(Surface),
        layout: t.Optional(t.Nullable(Layout)),
      }),
      closed({
        rkey: Rkey,
        cid: Cid,
        restyle: t.Literal(true),
        surface: Surface,
        layout: t.Optional(t.Nullable(Layout)),
      }),
      closed({ rkey: Rkey, cid: Cid, place: t.Literal(true), layout: t.Optional(t.Nullable(Layout)) }),
    ]),
    { maxItems: 100 },
  ),
});

export const SavedDocumentsBody = closed({
  saved: t.Array(closed({ rkey: Rkey, cid: Cid, index: Index })),
  deleted: t.Array(closed({ rkey: Rkey, index: Index })),
  /** Changed since the editor opened it, or a commit that may have landed: reload before saving again. */
  conflicts: t.Array(DraftRef),
  /** `field`, on a content write's refusal, names the refused field inside its content when there is one. */
  refused: t.Array(closed({ rkey: RkeyOrNew, code: RefusalCode, index: Index, field: t.Optional(ContentField) })),
  /** Not written; saving again is safe. */
  unsaved: t.Array(DraftRef),
  stopped: t.Optional(t.Union([t.Literal("pds_unreachable"), t.Literal("session_ended"), t.Literal("scope_missing")])),
});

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

/** Where a library image lives: the member's repo, or their personal space (domains/profile/pictures.ts). */
const Store = t.Union([t.Literal("public"), t.Literal("private")]);
export const PictureParams = closed({ file: Cid });
/** The caller's pictures, newest first: one per file, its records in either store, and the cards that use them. */
export const PicturesBody = closed({
  data: t.Array(
    closed({
      file: Cid,
      width: t.Integer({ minimum: 1 }),
      height: t.Integer({ minimum: 1 }),
      createdAt: t.String(),
      records: t.Array(closed({ store: Store, rkey: Rkey, cid: Cid }), { minItems: 1 }),
      uses: t.Array(closed({ store: Store, card: Rkey, kind: t.String({ maxLength: 64 }) })),
    }),
  ),
});
export const PictureConflict = Problem(409, ["conflict", "card_kept"]);
/** A picture draft (POST /me/images) to keep in the caller's personal space. */
export const NewPictureBody = closed({ draft: t.String({ format: "uuid" }) });
export const NewPictureAnswer = closed({ rkey: Rkey, cid: Cid });
export const NewPictureRefused = {
  404: Problem(404, ["image_draft_missing"]),
  409: Problem(409, ["conflict"]),
  502: Problem(502, ["record_invalid", "failed"]),
  503: Problem(503, ["authorization_unavailable", "pds_unreachable", "unavailable"]),
} as const;
