import { MAX_PICTURE_BYTES } from "#lib/image-library/picture-limit.ts";

/**
 * Room for the multipart envelope around the picture: the boundary lines and the part's headers, whose file name the
 * browser chooses. 64 KiB is far more than they take, and leaves the body within a few bytes of the picture's limit.
 */
const ENVELOPE_BYTES = 65_536;

/** The largest body POST /me/images accepts: one picture and its envelope. */
export const MAX_UPLOAD_BODY = MAX_PICTURE_BYTES + ENVELOPE_BYTES;

/**
 * How long receiving the picture may take: the largest body at an uplink of at least 4 Mbit/s (30 MB is 60 s there),
 * with 5 s to spare. A slower connection gets `http.deadline` for a full-size picture and can send a smaller one.
 */
export const BODY_READ_MS = Math.ceil((MAX_UPLOAD_BODY * 8) / 4_000_000) * 1000 + 5_000;

/**
 * How long backend may take once the picture is here: sending it on over the internal network and converting it
 * (apps/api IMAGE_WORKER_TIMEOUT_MS, 30 s by default), with 10 s to spare. It starts when the body has been read.
 */
export const BACKEND_MS = 40_000;

/** The route's whole deadline (policy.ts): the session check, the body, then backend, each within its own budget. */
export const UPLOAD_DEADLINE_MS = BODY_READ_MS + BACKEND_MS + 5_000;

/**
 * Pictures web holds at once, whoever sends them: each is held whole while it goes on to backend, so at most this many
 * times 30 MB. One member holds at most one (as backend's own `uploading` set does).
 */
export const MAX_IN_FLIGHT = 4;
