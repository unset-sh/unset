// GET /communities/<actor>: a community on unset's group host. Anyone sees what the host shows a stranger and its Public
// tab's cards; a member also sees where they stand with it, and, once in, who else is and the Members tab
// (?tab=members). Its forms join it, or leave it or withdraw the ask; an admin's answer the requests waiting.
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { bookmarkAction, bookmarkOf } from "#lib/server/bookmarks.ts";
import { pageSubject } from "#lib/bookmarks/subject.ts";
import { outsideAction, outsideChoiceOf } from "#lib/server/outside-content.ts";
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
  const [standing, bookmark, externalContent] = await Promise.all([
    member === undefined ? null : accounts.communityStanding(member.token, did, "read", locals.deadline),
    bookmarkOf(member, pageSubject(did), locals.deadline),
    outsideChoiceOf(member, locals.deadline),
  ]);
  const isMember = standing?.ok === true && standing.standing.status === "member";
  const editing = url.searchParams.has("edit") && member !== undefined && isMember;
  const [cards, members, owned] = await Promise.all([
    tab === "public"
      ? accounts.communityTab(did, { tab: "public" }, locals.deadline)
      : member !== undefined && isMember
        ? accounts.communityTab(did, { tab: "members", token: member.token }, locals.deadline)
        : null,
    member !== undefined && isMember ? accounts.communityMembers(member.token, did, locals.deadline) : null,
    editing ? accounts.communityTabCards(member.token, did, tab, locals.deadline) : null,
  ]);
  return {
    community: read.community,
    self: member?.did ?? null,
    tab,
    /** Null on the Members tab for anyone not in the community, who is told so, or when the tab failed to load. */
    cards: cards?.ok === true ? cards.cards : null,
    tabProblem: cards !== null && !cards.ok ? messageOf(refusalCode(cards, cookies)) : null,
    standing: standing?.ok ? standing.standing : null,
    members: members?.ok ? members.members : null,
    /** The tab's cards with their keys, while an admin edits it (?edit); null otherwise. */
    editing: owned?.ok ? owned.cards : null,
    editProblem: owned != null && !owned.ok ? messageOf(refusalCode(owned, cookies)) : null,
    problem: standing !== null && !standing.ok ? messageOf(refusalCode(standing, cookies)) : null,
    /** What the last save did, which its redirect names (?saved=add|remove). */
    saved: editing ? savedOf(url.searchParams.get("saved")) : null,
    bookmark,
    /** When another site's content in the tab's cards loads for this viewer (Core's outside content gate). */
    externalContent,
  };
};

type Tab = "public" | "members";

const savedOf = (raw: string | null) => (raw === "add" || raw === "remove" ? raw : null);

/** Joins the community, leaves it, or withdraws the ask; the page then shows where the member stands. */
async function change({ params, locals, cookies }: Parameters<Actions[string]>[0], to: "join" | "leave" | "withdraw") {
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

/** Lets in, or turns down, someone who asked to join; the API refuses anyone whose roles do not admit people. */
async function answer({ params, locals, cookies, request }: Parameters<Actions[string]>[0], admit: boolean) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const requester = String((await request.formData()).get("did") ?? "");
  if (!requester.startsWith("did:")) return fail(400, { error: messageOf("community.request_gone") });
  const done = await services().accounts.answerJoinRequest(
    member.token,
    params.actor,
    requester,
    admit,
    locals.deadline,
  );
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code) });
  }
  return { answered: admit ? "admitted" : "declined" } as const;
}

/** The most characters the add-card form takes; the full page editor takes longer cards. */
const TEXT_LIMIT = 10_000;

/** Adds a text card to a tab, or removes one, as the group; the API refuses anyone the host lets write nothing there. */
async function editTab(
  { params, locals, cookies, request, url }: Parameters<Actions[string]>[0],
  to: "add" | "remove",
) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const tab = form.get("tab") === "members" ? "members" : "public";
  const text = String(form.get("text") ?? "").trim();
  const rkey = String(form.get("rkey") ?? "");
  const cid = String(form.get("cid") ?? "");
  if (to === "add" ? text === "" || text.length > TEXT_LIMIT : rkey === "" || cid === "")
    return fail(400, { editing: true, error: messageOf("community.card_invalid") });
  const saved = await services().accounts.saveCommunityTab(
    member.token,
    params.actor,
    tab,
    [to === "add" ? { rkey: "", cid: "", text } : { rkey, cid, delete: true }],
    locals.deadline,
  );
  if (!saved.ok) {
    const code = refusalCode(saved, cookies);
    return fail(ERROR_CODES[code].status, { editing: true, error: messageOf(code) });
  }
  const { save } = saved;
  // Back to the editor without the action in the address, so a reload asks nothing again.
  if (save.saved.length + save.deleted.length === 1)
    redirect(303, `${url.pathname}?${tab === "members" ? "tab=members&" : ""}edit&saved=${to}`);
  if (save.conflicts.length > 0) return fail(409, { editing: true, error: messageOf("community.changed") });
  return fail(502, {
    editing: true,
    error: messageOf(save.refused.length > 0 ? "community.card_invalid" : "community.unreachable"),
  });
}

export const actions: Actions = {
  join: (event) => change(event, "join"),
  leave: (event) => change(event, "leave"),
  withdraw: (event) => change(event, "withdraw"),
  admit: (event) => answer(event, true),
  decline: (event) => answer(event, false),
  bookmark: bookmarkAction,
  outside: outsideAction,
  addCard: (event) => editTab(event, "add"),
  removeCard: (event) => editTab(event, "remove"),
};
