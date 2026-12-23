// POST /me/avatar: the picture draft (`draft`, from POST /me/images) to show as the member's avatar, or no `draft` to
// go back to their generated avatar (lib/components/avatar/avatar-picker.svelte), over the version of the profile the
// page showed (`cid`, empty for no record yet; none, or two, is a conflict). An endpoint, not a form action, for the
// reason POST /me/images is one: the editor's picker sits inside its save <form>. Answers 204, or a catalog code as plain
// text.
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { putCookie } from "#lib/server/sign-in/cookies.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";
import { plainRefusal as refused } from "#lib/server/route.ts";

const DRAFT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const POST: RequestHandler = async ({ request, locals, cookies }) => {
  // The policy requires a session, so the gate sent a visitor to sign in already; this stays closed if that changes.
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const draft = form?.get("draft") ?? null;
  if (draft !== null && (typeof draft !== "string" || !DRAFT.test(draft))) return refused("profile.invalid");
  const cid = form === null ? null : single(form, "cid");
  if (cid === null) return refused("profile.conflict");
  const saved = await services()
    .accounts.editProfile(member.token, { avatar: draft, cid }, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  if (!saved.ok) return refused(saved.code);
  putCookie(cookies, "avatar", saved.profile.avatar ?? "none");
  return new Response(null, { status: 204 });
};
