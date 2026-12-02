// GET /avatars/<did>[?v=<cid>]: the WebP picture the member chose as their avatar, read through backend from their PDS
// (lib/components/avatar/member-avatar.svelte). With `v`, only that version, which never changes, so it is kept for
// good; without it, whatever the member has now, kept five minutes. A member with no chosen picture answers a
// transparent pixel, so the generated avatar drawn under it shows, with no script and no broken-image mark.
import { error } from "@sveltejs/kit";
import { CID, DID } from "#lib/image-library/library-image.ts";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

const NONE = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);

export const GET: RequestHandler = async ({ params, url, locals }) => {
  const version = url.searchParams.get("v") ?? undefined;
  // The DID and CID shapes backend takes, as for a library image.
  if (params.did.length > 2048 || !DID.test(params.did) || (version !== undefined && !CID.test(version))) {
    error(404, { message: "http.not_found" });
  }
  const read = await services()
    .accounts.avatarImage(params.did, version, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  const cache = version === undefined ? "public, max-age=300" : "public, max-age=31536000, immutable";
  if (!read.ok && read.code !== "http.not_found") error(ERROR_CODES[read.code].status, { message: read.code });
  return new Response(read.ok ? read.bytes : NONE, {
    headers: {
      "content-type": read.ok ? "image/webp" : "image/png",
      "cache-control": read.ok ? cache : "public, max-age=300",
      "content-disposition": "inline",
    },
  });
};
