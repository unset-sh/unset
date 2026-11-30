// The page routes' request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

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
/** sh.unset.actor.page#gridPlace: a card's cell on the page's grid. Clamping and overlaps are the reader's. */
const Layout = closed({
  x: t.Integer({ minimum: 0 }),
  y: t.Integer({ minimum: 0 }),
  w: t.Integer({ minimum: 1 }),
  h: t.Integer({ minimum: 1 }),
});
const RefusalCode = t.Union([
  t.Literal("document_invalid"),
  t.Literal("image_address"),
  t.Literal("image_repeat"),
  t.Literal("document_empty"),
  t.Literal("not_listed"),
  t.Literal("page_full"),
  t.Literal("page_invalid"),
]);
/** A draft by its place in the request; a new card's rkey stays empty. */
const DraftRef = closed({ rkey: RkeyOrNew, index: Index });

/** The caller's markdown cards, each with the CID the editor must swap on and its layout on the page. */
export const OwnedDocumentsBody = closed({
  documents: t.Array(
    closed({ rkey: Rkey, cid: Cid, text: t.String({ minLength: 1, maxLength: 80_000 }), layout: t.Optional(Layout) }),
    { maxItems: 100 },
  ),
});

/** One Save. An empty rkey creates a card; a rkey and CID replace that card. */
export const DocumentEditBody = closed({
  documents: t.Array(closed({ rkey: RkeyOrNew, cid: CidOrNew, text: t.String({ minLength: 1, maxLength: 80_000 }) }), {
    maxItems: 100,
  }),
});

export const SavedDocumentsBody = closed({
  saved: t.Array(closed({ rkey: Rkey, cid: Cid, index: Index })),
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
