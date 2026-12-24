// POST /communities/<actor>/avatar: the picture draft (`draft`, from POST /me/images) to show as the community's avatar,
// or no `draft` to take it away (lib/components/avatar/avatar-picker.svelte on its settings page), over the version the
// community the page showed (`?community`) and the version it showed (`cid`, empty for no record yet; none, or two, is a conflict). Answers 204, or a catalog code as plain text,
// as POST /me/avatar does.
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { openedCommunity } from "#lib/server/opened-community.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";
import type { RequestHandler } from "./$types";

const DRAFT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const POST: RequestHandler = async ({ params, request, locals, url }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const draft = form?.get("draft") ?? null;
  if (draft !== null && (typeof draft !== "string" || !DRAFT.test(draft))) return refused("picture.unavailable");
  const [cid, another] = form?.getAll("cid") ?? [];
  if (typeof cid !== "string" || another !== undefined) return refused("profile.conflict");
  const save = async () => {
    const opened = await openedCommunity({ params, locals, url });
    if (!opened.ok) return opened;
    return services().accounts.setCommunityAvatar(member.token, opened.did, { draft, cid }, locals.deadline);
  };
  const saved = await save().catch((cause: unknown) => {
    if (cause instanceof AppError) return { ok: false as const, code: cause.code };
    throw cause;
  });
  return saved.ok ? new Response(null, { status: 204 }) : refused(saved.code);
};
