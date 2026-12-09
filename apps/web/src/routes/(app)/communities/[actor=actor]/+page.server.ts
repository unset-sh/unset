// GET /communities/<actor>: a community on unset's group host. Anyone sees what the host shows a stranger and its Public
// tab's cards; a member also sees where they stand with it, and, once in, who else is and the Members tab
// (?tab=members). Its forms join it, or leave it or withdraw the ask.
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
  if (url.pathname !== path) redirect(301, `${path}${url.search}`);
  const tab: Tab = url.searchParams.get("tab") === "members" ? "members" : "public";
  const accounts = services().accounts;
  const did = read.community.did;
  const member = locals.member;
  const [standing, bookmark] = await Promise.all([
    member === undefined ? null : accounts.communityStanding(member.token, did, "read", locals.deadline),
    bookmarkOf(member, pageSubject(did), locals.deadline),
  ]);
  const isMember = standing?.ok === true && standing.standing.status === "member";
  const [cards, members] = await Promise.all([
    tab === "public"
      ? accounts.communityTab(did, { tab: "public" }, locals.deadline)
      : member !== undefined && isMember
        ? accounts.communityTab(did, { tab: "members", token: member.token }, locals.deadline)
        : null,
    member !== undefined && isMember ? accounts.communityMembers(member.token, did, locals.deadline) : null,
  ]);
  return {
    community: read.community,
    tab,
    /** Null on the Members tab for anyone not in the community, who is told so instead. */
    cards: cards === null ? null : cards.ok ? cards.cards : [],
    tabProblem: cards !== null && !cards.ok ? messageOf(refusalCode(cards, cookies)) : null,
    standing: standing?.ok ? standing.standing : null,
    members: members?.ok ? members.members : null,
    problem: standing !== null && !standing.ok ? messageOf(refusalCode(standing, cookies)) : null,
    bookmark,
  };
};

type Tab = "public" | "members";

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
