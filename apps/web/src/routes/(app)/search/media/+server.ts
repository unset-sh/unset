// Relay only the native signed SearXNG path through the authenticated API. No destination fetch lives in web.
import { error } from "@sveltejs/kit";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, locals }) => {
  if (locals.member === undefined) error(401, { message: "login.session_ended" });
  const path = url.searchParams.get("path");
  if (path === null || path.length > 8192 || !path.startsWith("/image?")) error(404, { message: "http.not_found" });
  const read = await services()
    .accounts.searchMedia(locals.member.token, locals.deadline, path)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  if (!read.ok) error(ERROR_CODES[read.code].status, { message: read.code });
  return new Response(read.bytes, {
    headers: {
      "content-type": read.contentType,
      "cache-control": "private, no-store",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
    },
  });
};
