// The owner's cards as an editor reads and saves them: the caller's own page (modules/page) and a community tab
// (modules/communities) take the same shapes.
import { t } from "elysia";
import { SURFACES } from "../records/card-kinds.ts";
import type { OwnedSave } from "../documents/own-documents.ts";
import { CONTENT_FIELD } from "../documents/save-content.ts";
import { VISIBILITIES } from "../documents/visibility.ts";
import { closed, Layout } from "./schema.ts";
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
} from "./card-schema.ts";

export const Rkey = t.String({ minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9._:~-]+$" });
/** An rkey, or empty when the editor is creating a card and has no key yet. */
const RkeyOrNew = t.String({ maxLength: 512, pattern: "^[A-Za-z0-9._:~-]*$" });
/** The key the editor chose for a card it creates: a TID, as sh.unset.card's record key is (atproto.com/specs/tid). */
const NewKey = t.Optional(t.String({ pattern: "^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$" }));
export const Cid = t.String({ minLength: 1, maxLength: 256 });
export const CidOrNew = t.String({ maxLength: 256 });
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
  t.Literal("image_limit"),
  t.Literal("text_too_long"),
  t.Literal("list_too_long"),
  t.Literal("content_invalid"),
  t.Literal("content_refused"),
  t.Literal("audience_widened"),
]);
/**
 * A path inside a content write's `content` (`title`, `items/2/uri`, `buttons/0/address`, `images/1/alt`, `cover`),
 * list positions from 0.
 */
const ContentField = t.String({ maxLength: 64, pattern: CONTENT_FIELD });
/** A draft by its place in the request; a new card's rkey stays empty. */
const DraftRef = closed({ rkey: RkeyOrNew, index: Index });

const Text = t.String({ minLength: 1, maxLength: 80_000 });
/** The versions the editor had of the pictures a text shows: the text itself has only their addresses. */
const TextPictures = t.Optional(
  t.Array(closed({ uri: t.String({ minLength: 1, maxLength: 512 }), cid: Cid }), { maxItems: 100 }),
);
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

const PlacedFrom = t.Optional(t.Array(t.Nullable(Layout), { minItems: 1, maxItems: 2 }));

/** What every owner card carries: its record key, the CID the editor must swap on, and its layout on the page. */
/** A card's own level; absent follows the page. A card that is not public lives in the member's personal space. */
export const CardLevel = t.UnionEnum(VISIBILITIES);

/**
 * Pictures that a change took off the caller's last public card can still be opened by anyone, in the caller's repo: the
 * change is saved, and the server makes them private when it can. `picturesStay`: it cannot make some of them private,
 * as another app stored them larger than it reads or in another form, so they stay until they are deleted: in the
 * caller's pictures (`listed`), with that app (`unlisted`), or some each way (`both`).
 * `picturesRetried`: the last try could not read one of those, so it may yet be made private.
 */
export const PicturesLeft = {
  picturesPublic: t.Optional(t.Literal(true)),
  picturesStay: t.Optional(t.UnionEnum(["listed", "unlisted", "both"])),
  picturesRetried: t.Optional(t.Literal(true)),
};

const Owned = {
  rkey: Rkey,
  cid: Cid,
  layout: t.Optional(Layout),
  visibility: t.Optional(CardLevel),
  /** A change to fewer people others are already held to: still being written, or waiting for the member's choice. */
  unfinished: t.Optional(t.UnionEnum(["moving", "conflict"])),
  /** The unfinished change is a deletion: still tried (`moving`), or refused (`conflict`). The level is the one before. */
  deleting: t.Optional(t.Literal(true)),
  /** With `conflict`: the member's server was put back to an earlier state, which has a version that was closed or deleted. */
  putBack: t.Optional(t.Literal(true)),
};
const OwnedCard = t.Union([
  ...cardSchema(Owned, { keepEmpty: true }).anyOf,
  closed({ kind: t.Literal("unknown"), ...Owned, surface: t.Optional(Surface) }),
]);

/**
 * The caller's cards in page order, each as the public page shows it (`kind`, `surface?`, the typed body) with `Owned`.
 * A card with nothing to show is listed too, so its lists and text may be empty, and a card whose kind this version
 * does not know is `{kind: "unknown", surface?}` with no body. `versions` holds the public copy of each card whose
 * private one in `cards` differs from it. `noPage`: the caller has no page yet, and one they closed or lost, or chose a level
 * for that was never made, is not that: `pageGone` says that such a one is missing, and that choosing who sees it makes it.
 */
export const OwnedDocumentsBody = closed({
  // The public page's 100 and the private page's 100.
  cards: t.Array(OwnedCard, { maxItems: 200 }),
  versions: t.Optional(t.Array(OwnedCard, { maxItems: 100 })),
  noPage: t.Optional(t.Literal(true)),
  pageGone: t.Optional(t.Literal(true)),
  ...PicturesLeft,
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
 * A create names its record `key`, or is a 400; one whose key holds a card, or held one the caller deleted here, is a conflict and writes nothing. A
 * `key` on a stored card is a 400. `audience`, on an entry that writes text or content to the caller's own page, is the level the
 * editor showed the card at (its own, else the page's); one that more people would read now is refused
 * (`audience_widened`), and an absent one counts as only the caller. A community's tab is its audience: it is not read.
 * `pictures`, on a text entry, names the version of each picture the text shows, as the editor read it. One the stored
 * card does not list is taken from the caller's library only at that version, and refused (`image_address`) without it.
 * `from`, on an entry that changes a stored card's layout, lists where the editor may find the card (null: no layout).
 * One found anywhere else but the new place was moved meanwhile: a conflict, and nothing of that entry is written.
 * `firstPage`: the editor found the caller without a page (`OwnedDocumentsBody.noPage`), so this save may make their
 * first. A community's tab does not read it.
 */
export const DocumentEditBody = closed({
  documents: t.Array(
    t.Union([
      closed({
        rkey: RkeyOrNew,
        cid: CidOrNew,
        key: NewKey,
        audience: t.Optional(CardLevel),
        text: Text,
        pictures: TextPictures,
        layout: t.Optional(t.Nullable(Layout)),
        from: PlacedFrom,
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
        key: NewKey,
        audience: t.Optional(CardLevel),
        content: Content,
        surface: t.Optional(Surface),
        layout: t.Optional(t.Nullable(Layout)),
        from: PlacedFrom,
      }),
      closed({
        rkey: Rkey,
        cid: Cid,
        restyle: t.Literal(true),
        surface: Surface,
        layout: t.Optional(t.Nullable(Layout)),
        from: PlacedFrom,
      }),
      closed({
        rkey: Rkey,
        cid: Cid,
        place: t.Literal(true),
        layout: t.Optional(t.Nullable(Layout)),
        from: PlacedFrom,
      }),
    ]),
    { maxItems: 100 },
  ),
  firstPage: t.Optional(t.Literal(true)),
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
  /**
   * Deletions that did not finish, also listed above; nobody but the caller sees these cards any more. `again`: the
   * server goes on trying. Otherwise the caller deletes the card again or chooses who sees it.
   */
  undeleted: t.Optional(t.Array(closed({ rkey: Rkey, index: Index, again: t.Boolean() }))),
  ...PicturesLeft,
  stopped: t.Optional(t.UnionEnum(["pds_unreachable", "session_ended", "scope_missing", "page_gone"])),
});

/**
 * Whether every entry says of one card, once, what it is: a new card has no rkey and no CID, and names its `key`; a
 * known one names the CID the editor opened, and no key. So a card is never both edited and deleted.
 */
export function namesEachCardOnce(
  documents: readonly { readonly rkey: string; readonly cid: string; readonly key?: string }[],
): boolean {
  const seen = new Set<string>();
  for (const { rkey, cid, key } of documents) {
    if ((rkey === "") !== (cid === "")) return false;
    // Without one, a create sent again after its answer was lost would make a second card.
    if ((rkey === "") !== (key !== undefined)) return false;
    if (rkey !== "" && seen.has(rkey)) return false;
    seen.add(rkey);
  }
  return true;
}

/** A save's outcome as `SavedDocumentsBody` takes it, in lists the body may own. */
export const savedBody = ({ saved, deleted, conflicts, refused, unsaved, stopped }: OwnedSave) => ({
  saved: saved.map((document) => ({ ...document })),
  deleted: deleted.map((document) => ({ ...document })),
  conflicts: conflicts.map((document) => ({ ...document })),
  refused: refused.map((document) => ({ ...document })),
  unsaved: unsaved.map((document) => ({ ...document })),
  ...(stopped === undefined ? {} : { stopped }),
});
