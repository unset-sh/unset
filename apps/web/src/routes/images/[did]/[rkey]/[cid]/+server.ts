// GET /images/<did>/<rkey>/<cid>: a library image's WebP file, read through backend from its owner's PDS. A
// signed-in member's session goes along so a private card's picture can be answered. No answer is kept anywhere, so a
// picture is gone on unset as soon as its card is closed to the viewer, and why one viewer got none is told to nobody
// else. A refusal is its code in plain text, which the page reads (lib/image-library/pictures-sign-in.ts).
import { libraryImageAddress } from "#lib/image-library/library-image.ts";
import { services } from "#lib/server/compose.ts";
import { asRefusal, plainRefusal } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

const NOT_KEPT = { "cache-control": "no-store" };

export const GET: RequestHandler = async ({ params, locals }) => {
  const address = libraryImageAddress(params.did, params.rkey, params.cid);
  if (address === undefined) return plainRefusal("http.not_found", NOT_KEPT);
  const read = await services().accounts.libraryImage(address, locals.deadline, locals.member?.token).catch(asRefusal);
  if (!read.ok) return plainRefusal(read.code, NOT_KEPT);
  return new Response(read.bytes, {
    headers: {
      "content-type": "image/webp",
      ...NOT_KEPT,
      "content-disposition": "inline",
    },
  });
};
