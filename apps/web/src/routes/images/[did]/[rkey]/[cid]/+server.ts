// GET /images/<did>/<rkey>/<cid>: a library image's WebP file, read through backend from its owner's PDS. An answer
// is kept five minutes, the time moderation promises a takedown in. A signed-in member's session goes along so a
// private card's picture can be answered; that answer is kept in this browser's private cache only and varies on the
// session cookie. Sign-out and account deletion clear this origin's cache.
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
