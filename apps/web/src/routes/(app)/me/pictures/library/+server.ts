// GET and POST /me/pictures/library: the card editor's "From your pictures" (lib/image-library/
// library-picker.svelte). GET lists the member's pictures as JSON, each by one of its records, which the chooser draws
// through /images; POST makes a draft of one (the record's `rkey` and `cid`), answered as POST /me/images answers an
// upload, so the editor adds it the same way (lib/image-library/upload.ts reusePicture). The browser never calls backend.
import { AppError } from "#lib/errors/index.ts";
import { uploadOrigin } from "#lib/server/upload-origin.ts";
import { services } from "#lib/server/compose.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";
import { plainRefusal as refused } from "#lib/server/route.ts";

const unavailable = (cause: unknown) => {
  if (cause instanceof AppError) return { ok: false as const, code: cause.code };
  throw cause;
};

export const GET: RequestHandler = async ({ locals }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const read = await services().accounts.pictures(member.token, locals.deadline).catch(unavailable);
  if (!read.ok) return refused(read.code);
  const pictures = read.pictures.flatMap(({ file, width, height, records }) => {
    const [record] = records;
    if (record === undefined) return [];
    return [
      { file, width, height, rkey: record.rkey, cid: record.cid, private: records.every((r) => r.store === "private") },
    ];
  });
  return Response.json({ did: member.did, pictures }, { headers: { "cache-control": "private, no-store" } });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const rkey = form === null ? null : single(form, "rkey");
  const cid = form === null ? null : single(form, "cid");
  if (rkey === null || cid === null) return refused("pictures.not_found");
  const deadline = AbortSignal.any([locals.deadline, request.signal]);
  const drafted = await services()
    .accounts.libraryDraft(member.token, { rkey, cid }, uploadOrigin(request, locals.clientIp), deadline)
    .catch(unavailable);
  return drafted.ok ? Response.json(drafted.draft, { status: 201 }) : refused(drafted.code);
};
