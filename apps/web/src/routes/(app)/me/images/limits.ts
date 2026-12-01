import { MAX_PICTURE_BYTES } from "#lib/card-board/upload.ts";

/**
 * Room for the multipart envelope around the picture: the boundary lines and the part's headers, whose file name the
 * browser chooses. 64 KiB is far more than they take, and leaves the body within a few bytes of the picture's limit.
 */
const ENVELOPE_BYTES = 65_536;

/** The largest body POST /me/images accepts: one picture and its envelope. */
export const MAX_UPLOAD_BODY = MAX_PICTURE_BYTES + ENVELOPE_BYTES;
