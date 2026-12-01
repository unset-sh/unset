// POST /me/images: one picture from the owner page's editor, as multipart/form-data (the gate takes form bodies only),
// sent on to backend's POST /me/images as its bytes. The browser never calls backend. The answer is the draft (201,
// JSON) the page names in its next save, or a catalog code as plain text with its status, as the gate's own refusals
// are, so the page reads every failure the same way (upload.ts).
import type { ErrorCode } from "#lib/errors/index.ts";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { MAX_PICTURE_BYTES } from "#lib/card-board/upload.ts";
import { services } from "#lib/server/compose.ts";
import type { RequestHandler } from "./$types";

const refused = (code: ErrorCode): Response =>
  new Response(`${code}\n`, {
    status: ERROR_CODES[code].status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

export const POST: RequestHandler = async ({ request, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const picture = form?.get("picture");
  if (!(picture instanceof File) || picture.size === 0) return refused("http.bad_request");
  if (picture.size > MAX_PICTURE_BYTES) return refused("picture.too_large");
  const bytes = new Uint8Array(await picture.arrayBuffer());
  const answer = await services()
    .accounts.uploadImage(member.token, bytes, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  if (!answer.ok) return refused(answer.code);
  return Response.json(answer.draft, { status: 201, headers: { "cache-control": "no-store" } });
};
