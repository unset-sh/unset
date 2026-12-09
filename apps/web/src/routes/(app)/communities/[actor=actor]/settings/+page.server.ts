// GET and POST /communities/<actor>/settings: an admin changes how people join. A plain form, so it works with no
// script; the API writes the group's config as the admin, and the group host refuses anyone whose roles may not.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { joinPolicyOf } from "../../join-policy.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const accounts = services().accounts;
  const read = await accounts.community(params.actor, locals.deadline);
  if (!read.ok) error(read.code === "http.not_found" ? 404 : 503, read.code);
  const did = read.community.did;
  const [standing, members] = await Promise.all([
    accounts.communityStanding(member.token, did, "read", locals.deadline),
    accounts.communityMembers(member.token, did, locals.deadline),
  ]);
  if (!standing.ok) error(ERROR_CODES[refusalCode(standing, cookies)].status, messageOf(standing.code));
  const admin = members.ok && members.members.some((each) => each.did === member.did && each.roles.includes("admin"));
  if (!admin) error(403, messageOf("community.settings_forbidden"));
  return { community: read.community, joinPolicy: standing.standing.joinPolicy ?? "open" };
};

export const actions: Actions = {
  default: async ({ params, request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const joinPolicy = joinPolicyOf((await request.formData()).get("joinPolicy") ?? "");
    if (joinPolicy === null) return fail(400, { error: "Choose how people join." });
    const done = await services().accounts.setCommunityJoinPolicy(
      member.token,
      params.actor,
      joinPolicy,
      locals.deadline,
    );
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return { saved: joinPolicy };
  },
};
