// POST /me/avatar: the picture draft (`draft`, from POST /me/images) to show as the member's avatar, or no `draft` to
// go back to their generated avatar (lib/components/avatar/avatar-picker.svelte). An endpoint, not a form action, for
// the reason POST /me/images is one: the editor's picker sits inside its save <form>. Answers 204, or a catalog code as
// plain text.
import { text } from "@sveltejs/kit";
import { AppError, ERROR_CODES, type ErrorCode } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import type { RequestHandler } from "./$types";

const DRAFT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const refused = (code: ErrorCode) =>
  text(`${code}\n`, { status: ERROR_CODES[code].status, headers: { "content-type": "text/plain; charset=utf-8" } });

export const POST: RequestHandler = async ({ request, locals, cookies }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const draft = (await request.formData().catch(() => null))?.get("draft") ?? null;
  if (draft !== null && (typeof draft !== "string" || !DRAFT.test(draft))) return refused("profile.invalid");
  const saved = await services()
    .accounts.editProfile(member.token, { avatar: draft }, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  if (!saved.ok) return refused(saved.code);
  putCookie(cookies, "avatar", saved.profile.avatar ?? "none");
  return new Response(null, { status: 204 });
};
