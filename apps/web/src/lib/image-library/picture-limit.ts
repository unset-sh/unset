// Imports nothing, so the production server (server.ts, which runs without an install) can read it through the
// upload route's body cap.

/** The most bytes one picture may have (apps/api src/modules/images/model.ts `MAX_UPLOAD_BYTES`): a camera photo. */
export const MAX_PICTURE_BYTES = 30_000_000;
