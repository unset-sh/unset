// The picture upload route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../shared/http/problem.ts";
import { closed } from "../../shared/http/schema.ts";

/** The most bytes one upload may send: a camera photo (apps/image-worker/src/convert.ts `MAX_UPLOAD_BYTES`). */
export const MAX_UPLOAD_BYTES = 30_000_000;

/** A draft: its id for an image use on a save, and the converted file's pixel size. */
export const DraftBody = closed({
  id: t.String({ format: "uuid" }),
  width: t.Integer({ minimum: 1, maximum: 2560 }),
  height: t.Integer({ minimum: 1, maximum: 2560 }),
});

export const UploadRefused = {
  401: Problem(401, ["no_session", "session_ended"]),
  403: Problem(403, ["untrusted_origin", "forbidden", "uploads_off"]),
  413: Problem(413, ["payload_too_large", "too_large"]),
  422: Problem(422, ["invalid_request", "refused", "unsupported", "animated", "unreadable", "too_detailed"]),
  429: Problem(429, ["too_many", "new_member_limit"]),
  503: Problem(503, ["authorization_unavailable", "busy", "unavailable", "trust_unavailable"]),
} as const;

/**
 * A library image's address: the owner's DID (`actor`, as in every /users/:actor route, but only a DID), the record key and the record version (CID) a card's use names
 * (sh.unset.embed.defs#imageRef). Each is checked again by the DID resolver and the PDS; these bound the request.
 */
export const LibraryImageParams = closed({
  actor: t.String({
    minLength: 8,
    maxLength: 2048,
    pattern: "^did:[a-z]+:[A-Za-z0-9._:%-]+$",
  }),
  rkey: t.String({
    minLength: 1,
    maxLength: 512,
    pattern: "^[A-Za-z0-9._:~-]+$",
  }),
  cid: t.String({ minLength: 8, maxLength: 256, pattern: "^b[a-z2-7]+$" }),
});

export const AvatarParams = closed({
  actor: LibraryImageParams.properties.actor,
});
export const AvatarQuery = closed({
  cid: t.Optional(LibraryImageParams.properties.cid),
});

export const LibraryImageRefused = {
  403: Problem(403, ["untrusted_origin", "scope_missing"]),
  404: Problem(404, ["not_found"]),
  502: Problem(502, ["failed"]),
  503: Problem(503, ["pds_unreachable"]),
} as const;

/** One of the caller's own library images, by record key and version, to draft again for a card. */
export const LibraryDraftBody = closed({
  rkey: LibraryImageParams.properties.rkey,
  cid: LibraryImageParams.properties.cid,
});
