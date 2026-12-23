// POST /me/link-previews: what an article's page says about itself, for the card form's autofill
// (lib/components/cards/article-form.svelte). Backend reads the page and its picture; the browser never reaches the
// other site, and adds the picture as an ordinary upload.
import { AppError } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { RequestHandler } from "./$types";

const unavailable = (cause: unknown) => {
  if (cause instanceof AppError) return { ok: false as const, code: cause.code };
  throw cause;
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const member = locals.member;
  if (member === undefined) return refused("login.session_ended");
  const form = await request.formData().catch(() => null);
  const address = form === null ? null : single(form, "address");
  if (address === null || !URL.canParse(address) || new URL(address).protocol !== "https:") {
    return refused("link.unreadable");
  }
  const read = await services().accounts.linkPreview(member.token, address, locals.deadline).catch(unavailable);
  return read.ok
    ? Response.json(only(read.preview, "title", "description", "publishedAt", "picture"), {
        headers: { "cache-control": "private, no-store" },
      })
    : refused(read.code);
};
