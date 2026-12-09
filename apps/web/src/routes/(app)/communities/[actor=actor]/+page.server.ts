// GET /communities/<actor>: a community on unset's group host. Anyone sees what the host shows a stranger; a member
// also sees where they stand with it, and, once in, who else is. Its forms join it, or leave it or withdraw the ask.
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { bookmarkAction, bookmarkOf } from "#lib/server/bookmarks.ts";
import { pageSubject } from "#lib/bookmarks/subject.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, url, locals, setHeaders, cookies }) => {
  const read = await services().accounts.community(params.actor, locals.deadline);
  if (!read.ok) {
    setHeaders({ "cache-control": "no-cache" });
    error(read.code === "http.not_found" ? 404 : 503, read.code);
  }
  // During SSR, resolve() answers a path relative to the request ("../communities/x"), so compare the absolute one.
  const path = new URL(resolve("/(app)/communities/[actor=actor]", { actor: read.community.handle }), url).pathname;
  if (url.pathname !== path) redirect(301, path);
  const member = locals.member;
  if (member === undefined)
    return {
      community: read.community,
      standing: null,
      members: null,
      problem: null,
      bookmark: null,
    };
  const accounts = services().accounts;
  const [standing, bookmark] = await Promise.all([
    accounts.communityStanding(member.token, read.community.did, "read", locals.deadline),
    bookmarkOf(member, pageSubject(read.community.did), locals.deadline),
  ]);
  if (!standing.ok)
    return {
      community: read.community,
      standing: null,
      members: null,
      problem: messageOf(refusalCode(standing, cookies)),
      bookmark,
    };
  const members =
    standing.standing.status === "member"
      ? await accounts.communityMembers(member.token, read.community.did, locals.deadline)
      : null;
  return {
    community: read.community,
    standing: standing.standing,
    members: members?.ok ? members.members : null,
    problem: null,
    bookmark,
  };
};

/** Joins the community, or leaves it; the page then shows where the member stands. */
async function change({ params, locals, cookies }: Parameters<Actions[string]>[0], to: "join" | "leave") {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const accounts = services().accounts;
  const done =
    to === "join"
      ? await accounts.communityStanding(member.token, params.actor, "join", locals.deadline)
      : await accounts.leaveCommunity(member.token, params.actor, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code) });
  }
  return { changed: to };
}

export const actions: Actions = {
  join: (event) => change(event, "join"),
  leave: (event) => change(event, "leave"),
  bookmark: bookmarkAction,
};
