// The page routes' request and response schemas.
import { t } from "elysia";
import { VISIBILITIES } from "../../domains/page/visibility.ts";
import { Problem } from "../../server/http/problem.ts";
import { closed } from "../../server/http/schema.ts";
import { CardLevel, Cid, Rkey } from "../../server/http/document-schema.ts";

/** The levels sh.unset.actor.page `visibility` knows (packages/lexicons/lexicons/sh/unset/actor/page.json), earlier ones included. */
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

/** Who sees one card from now on: its own level, or null to follow the page's. `cid` is the version the editor shows. */
export const CardVisibilityBody = closed({ cid: Cid, visibility: t.Nullable(CardLevel) });
export const CardVisibilityParams = closed({ rkey: Rkey });
/** The card where it now is: the CID a later save swaps on, and its own level. */
export const CardVisibilityAnswer = closed({ cid: Cid, visibility: t.Optional(CardLevel) });
export const CardMissing = Problem(404, ["not_found"]);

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
