// POST /communities/<actor>/avatar: the picture draft (`draft`, from POST /me/images) to show as the community's avatar,
// or no `draft` to take it away (lib/components/avatar/avatar-picker.svelte on its settings page). Answers 204, or a
// catalog code as plain text, as POST /me/avatar does.
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

const DRAFT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const POST: RequestHandler = async ({ params, request, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const draft = (await request.formData().catch(() => null))?.get("draft") ?? null;
  if (draft !== null && (typeof draft !== "string" || !DRAFT.test(draft))) return refused("picture.unavailable");
  const saved = await services()
    .accounts.setCommunityAvatar(member.token, params.actor, draft, locals.deadline)
    .catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
  return saved.ok ? new Response(null, { status: 204 }) : refused(saved.code);
};
