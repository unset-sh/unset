// GET /settings/account: the member's handle and DID, read with their profile; a session that has ended sends the
// member to sign in again.
import { redirect } from "@sveltejs/kit";
import { messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  if (locals.member === undefined) throw new Error("account: reached without a session");
  const read = await services().accounts.profile(locals.member.token, locals.deadline);
  if (read.ok) return { account: { did: read.profile.did, handle: read.profile.handle ?? null }, error: null };
  if (read.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", read.code));
  }
  return { account: null, error: messageOf(read.code) };
};
