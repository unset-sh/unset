// GET /images/<did>/<rkey>/<cid>: a library image's WebP file, read through backend from its owner's PDS
// (lib/image-library/library-image.ts). Backend checked the bytes are the very file the record version names, but the
// picture may be deleted, taken down by moderation, or leave the cards the reader may see, so an answer is kept five
// minutes, the time moderation promises a takedown in (deploy/services/ozone). A signed-in member's session goes along,
// so backend can answer a private card's picture from the owner's personal space when they may see it; that answer is
// kept for the same five minutes in this browser's own cache only, never a shared one, and varies on the session
// cookie, so a reload does not spend the image limit again. Sign-out and account deletion clear this origin's cache
// (Clear-Site-Data "cache"), so it is not left on a shared device.
import { error } from "@sveltejs/kit";
import { libraryImageAddress } from "#lib/image-library/library-image.ts";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals }) => {
  const address = libraryImageAddress(params.did, params.rkey, params.cid);
  if (address === undefined) error(404, { message: "http.not_found" });
  const read = await services()
    .accounts.libraryImage(address, locals.deadline, locals.member?.token)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  if (!read.ok) error(ERROR_CODES[read.code].status, { message: read.code });
  return new Response(read.bytes, {
    headers: {
      "content-type": "image/webp",
      ...(locals.member === undefined
        ? { "cache-control": "public, max-age=300" }
        : { "cache-control": "private, max-age=300", vary: "Cookie" }),
      "content-disposition": "inline",
    },
  });
};
