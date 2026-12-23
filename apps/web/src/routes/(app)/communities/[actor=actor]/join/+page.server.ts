// GET and POST /communities/<actor>/join: the request form of a community that approves members. It shows the rules and
// asks the join form's questions; the answers go with the request, which only the asker and its admins see. A plain
// form, so it works with no script.
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { Actions, PageServerLoad } from "./$types";

const back = (actor: string) => resolve("/(app)/communities/[actor=actor]", { actor });

export const load: PageServerLoad = async ({ params, locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const accounts = services().accounts;
  const read = await accounts.community(params.actor, locals.deadline);
  if (!read.ok) error(read.code === "http.not_found" ? 404 : 503, read.code);
  const [standing, form] = await Promise.all([
    accounts.communityStanding(member.token, read.community.did, "read", locals.deadline),
    accounts.communityJoinForm(read.community.did, locals.deadline),
  ]);
  if (!standing.ok) error(ERROR_CODES[refusalCode(standing, cookies)].status, messageOf(standing.code));
  if (standing.standing.status !== "none" || standing.standing.joinPolicy !== "approval")
    redirect(303, back(read.community.handle));
  if (!form.ok) error(ERROR_CODES[refusalCode(form, cookies)].status, messageOf(form.code));
  return { community: only(read.community, "did", "handle", "about"), form: only(form.form, "rules", "questions") };
};

export const actions = {
  default: async ({ params, request, locals, cookies }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const answers = (await request.formData()).getAll("answer").filter((each) => typeof each === "string");
    const asked = await services().accounts.askToJoinCommunity(member.token, params.actor, answers, locals.deadline);
    if (!asked.ok) {
      const code = refusalCode(asked, cookies);
      return fail(ERROR_CODES[code].status, { answers, error: messageOf(code) });
    }
    redirect(303, back(params.actor));
  },
} satisfies Actions;
