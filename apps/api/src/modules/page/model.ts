// The page routes' request and response schemas.
import { t } from "elysia";
import { VISIBILITIES } from "../../shared/documents/visibility.ts";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";
import { CardLevel, Cid, PicturesLeft, Rkey } from "../../shared/http/document-schema.ts";

/** The levels sh.unset.actor.page `visibility` knows (packages/lexicons/lexicons/sh/unset/actor/page.json), earlier ones included. */
const Level = t.UnionEnum(VISIBILITIES);

const Unfinished = t.UnionEnum(["moving", "conflict"]);

/** Who sees the caller's profile, as their main page chooses it. */
export const PageBody = closed({
  visibility: Level,
  /** Cards not moved to match the new level yet: the PDS did not answer, or time was over. The server goes on with them. */
  unmoved: t.Optional(t.Integer({ minimum: 1 })),
  /**
   * Cards that wait for the member's choice (`conflict` on the card) while a copy of them is still in
   * the public repo, with its pictures. Only that choice ends it; the server does not go on with them.
   */
  undecided: t.Optional(t.Integer({ minimum: 1 })),
  /**
   * A change to fewer people that others are already held to: `moving` while the server is still writing it, `conflict`
   * when only choosing again ends it.
   */
  unfinished: t.Optional(Unfinished),
  /** With `conflict`: the caller's server was put back to an earlier state, in which more people could see the page. */
  putBack: t.Optional(t.Literal(true)),
  /** After a change to more people that is saved: the copies for the audiences are not published yet; the server does it. */
  late: t.Optional(t.Literal(true)),
  ...PicturesLeft,
  /** On a read: whether the member ever chose a level (setup asks until they have). */
  chosen: t.Optional(t.Boolean()),
});
export const PageEditBody = closed({ visibility: Level });

/**
 * Who sees one card from now on: its own level, or null to follow the page's. `cid` is the version the editor shows;
 * `keep` says it is the one to keep of two that differ, and the other is removed.
 */
export const CardVisibilityBody = closed({
  cid: Cid,
  visibility: t.Nullable(CardLevel),
  keep: t.Optional(t.Literal(true)),
});
export const CardVisibilityParams = closed({ rkey: Rkey });
/**
 * The card where it now is: the CID a later save swaps on, and its own level. `unfinished`: others are held to the
 * level already, and the server is still moving the card.
 */
export const CardVisibilityAnswer = closed({
  cid: Cid,
  visibility: t.Optional(CardLevel),
  unfinished: t.Optional(t.Literal("moving")),
  /** As PageBody's. */
  late: t.Optional(t.Literal(true)),
  ...PicturesLeft,
});
export const CardMissing = Problem(404, ["not_found"]);

/** Refusals both routes share: no session, the grant gone, not allowed, or a server that did not answer. */
export const PageRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "scope_missing"]),
  503: Problem(503, ["authorization_unavailable", "busy", "pds_unreachable"]),
} as const;
/** For the page's level: an answer in time whatever happens, also when nobody can tell yet what holds. */
export const LevelRefused = Problem(503, ["authorization_unavailable", "busy", "outcome_unknown", "pds_unreachable"]);
export const ReadFailed = Problem(502, ["failed"]);
export const BadBody = Problem(400, ["invalid_request"]);
/** `page_gone`: an earlier save may still land, and only a page the member sets up again rules that out. */
export const CardLevelConflict = Problem(409, ["conflict", "page_gone"]);
export const WriteConflict = Problem(409, ["conflict"]);
export const WriteFailed = Problem(502, ["record_invalid", "failed"]);

/** Where a library image lives: the member's repo, or their personal space (modules/page/pictures.ts). */
const Store = t.Union([t.Literal("public"), t.Literal("private")]);
export const PictureParams = closed({ file: Cid });
/** The keys of the picture's records, as `GET /me/pictures` gave them, apart by commas. */
export const PictureQuery = closed({
  records: t.Optional(t.String({ maxLength: 4096, pattern: "^[A-Za-z0-9._:~-]{1,512}(,[A-Za-z0-9._:~-]{1,512})*$" })),
});
/**
 * The picture is gone for everyone else and not deleted yet. `again`: the server keeps trying; without it only the member
 * goes on, by deleting it again or keeping it. `reason`: why this try did not do it.
 */
export const PictureHeldBody = closed({
  again: t.Boolean(),
  reason: t.UnionEnum(["pds_unreachable", "session_ended", "scope_missing", "failed", "card_kept", "page_gone"]),
});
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
      /** Only the space has it. Absent when a public record names its file too, or when that could not be told. */
      private: t.Optional(t.Literal(true)),
      /** Deleted, and not gone yet: nobody else sees it. The server tries `again`, or `asks` the member. */
      deleting: t.Optional(t.UnionEnum(["again", "asks"])),
      /**
       * The server cannot make it private once no public card shows it: its file is none it can keep, as the last try
       * `read` it. `retried`: that try could not read it, so this is what an earlier one saw.
       */
      stays: t.Optional(t.UnionEnum(["read", "retried"])),
    }),
  ),
});
/** A picture draft (POST /me/images) to keep in the caller's personal space. */
export const NewPictureBody = closed({ draft: t.String({ format: "uuid" }) });
export const NewPictureAnswer = closed({ rkey: Rkey, cid: Cid });
export const NewPictureRefused = {
  404: Problem(404, ["image_draft_missing"]),
  409: Problem(409, ["conflict"]),
  502: Problem(502, ["record_invalid", "failed"]),
  503: Problem(503, ["authorization_unavailable", "busy", "pds_unreachable", "unavailable"]),
} as const;
