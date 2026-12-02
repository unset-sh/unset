// The picture size limit, shared by the editor (upload.ts, in the browser) and the upload route (routes/(app)/me/images,
// on the server). It has no imports, so the web image's runtime, which runs the route's policy without node_modules,
// can load it (Dockerfile, scripts/image.test.ts).

/** The most bytes one picture may have (apps/api src/modules/images/model.ts `MAX_UPLOAD_BYTES`): a camera photo. */
export const MAX_PICTURE_BYTES = 30_000_000;
