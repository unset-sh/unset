// GET /images/<did>/<rkey>/<cid>: a library image's WebP file, read through backend from its owner's PDS. A
// signed-in member's session goes along so a private card's picture can be answered. No answer is kept anywhere, so a
// picture is gone on unset as soon as its card is closed to the viewer.
import { error } from "@sveltejs/kit";
import { libraryImageAddress } from "#lib/image-library/library-image.ts";
import { ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { asRefusal } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals }) => {
  const address = libraryImageAddress(params.did, params.rkey, params.cid);
  if (address === undefined) error(404, "http.not_found");
  const read = await services().accounts.libraryImage(address, locals.deadline, locals.member?.token).catch(asRefusal);
  if (!read.ok) error(ERROR_CODES[read.code].status, { message: read.code });
  return new Response(read.bytes, {
    headers: {
      "content-type": "image/webp",
      "cache-control": "no-store",
      "content-disposition": "inline",
    },
  });
};
