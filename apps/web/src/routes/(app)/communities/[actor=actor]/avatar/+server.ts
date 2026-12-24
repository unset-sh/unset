// POST /communities/<actor>/avatar: the picture draft (`draft`, from POST /me/images) to show as the community's avatar,
// or no `draft` to take it away (lib/components/avatar/avatar-picker.svelte on its settings page), over the version the
// page showed (`cid`, empty for no record yet; none, or two, is a conflict). Answers 204, or a catalog code as plain text,
// as POST /me/avatar does.
import { services } from "#lib/server/compose.ts";
import { asRefusal, plainRefusal as refused } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

const DRAFT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const POST: RequestHandler = async ({ params, request, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const draft = form?.get("draft") ?? null;
  if (draft !== null && (typeof draft !== "string" || !DRAFT.test(draft))) return refused("picture.unavailable");
  const [cid, another] = form?.getAll("cid") ?? [];
  if (typeof cid !== "string" || another !== undefined) return refused("profile.conflict");
  const saved = await services()
    .accounts.setCommunityAvatar(member.token, params.actor, { draft, cid }, locals.deadline)
    .catch(asRefusal);
  return saved.ok ? new Response(null, { status: 204 }) : refused(saved.code);
};
