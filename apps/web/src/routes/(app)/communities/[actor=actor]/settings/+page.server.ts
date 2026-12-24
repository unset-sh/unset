// GET and POST /communities/<actor>/settings: an admin changes how people join, and the rules and questions people who
// ask to join see. Plain forms, so they work with no script; the API writes as the group, as the admin, and the group
// host refuses anyone whose roles may not.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { openedCommunity, openedElsewhere } from "#lib/server/opened-community.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { JoinForm } from "#lib/server/accounts/index.ts";
import { joinPolicyOf } from "../../join-policy.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, url, locals, cookies }) => {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const accounts = services().accounts;
  const read = await accounts.community(params.actor, locals.deadline);
  if (!read.ok) error(read.code === "http.not_found" ? 404 : 503, read.code);
  const did = read.community.did;
  if (openedElsewhere(url, did)) return { moved: true as const };
  const [standing, form] = await Promise.all([
    accounts.communityStanding(member.token, did, "read", locals.deadline),
    accounts.communityJoinForm(did, locals.deadline),
  ]);
  if (!standing.ok) error(ERROR_CODES[refusalCode(standing, cookies)].status, messageOf(standing.code));
  if (!standing.standing.tabs.includes("admins")) error(403, messageOf("community.settings_forbidden"));
  if (!form.ok) error(ERROR_CODES[refusalCode(form, cookies)].status, messageOf(form.code));
  const avatar = await accounts.communityAvatar(member.token, did, locals.deadline);
  if (!avatar.ok) error(ERROR_CODES[refusalCode(avatar, cookies)].status, messageOf(avatar.code));
  return {
    community: only(read.community, "did", "handle", "about"),
    /** Null while the host does not say, which is not a choice to show or save. */
    joinPolicy: standing.standing.joinPolicy ?? null,
    form: only(form.form, "rules", "questions"),
    // One read gives the picture shown and its version, so a change is never made over a picture the page did not show.
    avatar: { file: avatar.avatar, cid: avatar.cid },
  };
};

/** The posted join form: rule titles and texts pair up by position, and entries left empty are dropped. */
function postedForm(data: FormData): JoinForm {
  const texts = data.getAll("ruleText").map(String);
  const rules = data
    .getAll("ruleTitle")
    .map(String)
    .flatMap((title, index) => {
      const text = (texts[index] ?? "").trim();
      return title.trim() === "" ? [] : [text === "" ? { title: title.trim() } : { title: title.trim(), text }];
    });
  const questions = data
    .getAll("question")
    .filter((each) => typeof each === "string")
    .map((each) => each.trim())
    .filter((each) => each !== "");
  return { rules, questions };
}

export const actions = {
  joinForm: async ({ params, request, locals, cookies, url }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const form = postedForm(await request.formData());
    const opened = await openedCommunity({ params, locals, url });
    if (!opened.ok) {
      const moved = opened.code === "community.moved";
      return fail(ERROR_CODES[opened.code].status, { form, moved, formError: messageOf(opened.code) });
    }
    const done = await services().accounts.saveCommunityJoinForm(member.token, opened.did, form, locals.deadline);
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { form, formError: messageOf(code) });
    }
    return { formSaved: true };
  },
  joinPolicy: async ({ params, request, locals, cookies, url }) => {
    const member = locals.member;
    if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
    const joinPolicy = joinPolicyOf((await request.formData()).get("joinPolicy") ?? "");
    if (joinPolicy === null) return fail(400, { error: "Choose how people join." });
    const opened = await openedCommunity({ params, locals, url });
    if (!opened.ok) {
      const moved = opened.code === "community.moved";
      return fail(ERROR_CODES[opened.code].status, { moved, error: messageOf(opened.code) });
    }
    const done = await services().accounts.setCommunityJoinPolicy(
      member.token,
      opened.did,
      joinPolicy,
      locals.deadline,
    );
    if (!done.ok) {
      const code = refusalCode(done, cookies);
      return fail(ERROR_CODES[code].status, { error: messageOf(code) });
    }
    return { saved: joinPolicy };
  },
} satisfies Actions;
