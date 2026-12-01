// The page routes' request and response schemas.
import { t } from "elysia";
import { SURFACES } from "../../domains/profile/save-document.ts";
import { Problem } from "../../server/problem.ts";
import { closed, Layout } from "../../server/schema.ts";

/** The levels sh.unset.actor.page `visibility` knows (packages/lexicons/lexicons/sh/unset/actor/page.json). */
const Level = t.Union([t.Literal("public"), t.Literal("signed-in"), t.Literal("owner-only")]);

/** Who sees the caller's profile, as their main page chooses it. */
export const PageBody = closed({ visibility: Level });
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
]);
/** A draft by its place in the request; a new card's rkey stays empty. */
const DraftRef = closed({ rkey: RkeyOrNew, index: Index });

const Text = t.String({ minLength: 1, maxLength: 80_000 });

/**
 * The caller's markdown cards in page order, each with the CID the editor must swap on, its layout on the page and
 * its surface when it is one this version knows.
 */
export const OwnedDocumentsBody = closed({
  documents: t.Array(
    closed({ rkey: Rkey, cid: Cid, text: Text, layout: t.Optional(Layout), surface: t.Optional(Surface) }),
    { maxItems: 100 },
  ),
});

/**
 * One Save, in the order the editor shows the cards. An empty rkey creates a card; a rkey and CID replace that card's
 * text and surface and place it; `layout: null` removes its layout, and an absent layout or surface keeps the stored
 * one. `delete: true` deletes the card it names. `place: true`, with a rkey, CID and an optional `layout`, only places
 * the card: its record is not written, so a save that only moves cards does not carry their text.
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
      // `place: true` is required, as `delete: true` is: Elysia removes the fields a union member does not name, so an
      // entry with no marker would also take in any edit the edit shape refuses, its text dropped.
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
  refused: t.Array(closed({ rkey: RkeyOrNew, code: RefusalCode, index: Index })),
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
