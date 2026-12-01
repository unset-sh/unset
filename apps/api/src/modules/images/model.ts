// The picture upload route's request and response schemas.
import { t } from "elysia";
import { Problem } from "../../server/problem.ts";
import { closed } from "../../server/schema.ts";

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
  422: Problem(422, ["invalid_request", "unsupported", "animated", "unreadable", "too_detailed"]),
  429: Problem(429, ["too_many"]),
  503: Problem(503, ["authorization_unavailable", "busy", "unavailable"]),
} as const;
