// GET /communities: the communities the member is in, and where to start one. A visitor is told what they are.
import { messageOf } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) return { signedIn: false, communities: null, more: false, error: null };
  const listed = await services().accounts.myCommunities(member.token, locals.deadline);
  if (listed.ok)
    return {
      signedIn: true,
      communities: listed.communities.map((each) => only(each, "did", "handle", "displayName")),
      more: listed.more,
      error: null,
    };
  return { signedIn: true, communities: null, more: false, error: messageOf(refusalCode(listed, cookies)) };
};
