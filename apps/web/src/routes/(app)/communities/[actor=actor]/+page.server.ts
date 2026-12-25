// GET /communities/<actor>: a community on unset's group host. Anyone sees what the host shows a stranger and its Public
// tab's cards; a member also sees where they stand with it, and, once in, who else is and the role tabs they read
// (?tab=members, ?tab=admins) and its Activity (?tab=activity). Its forms join it, or leave it or withdraw the ask; an admin's answer the requests waiting
// and save a tab from the shared page editor (?edit).
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Accounts } from "#lib/server/backend/accounts.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { openedCommunity } from "#lib/server/opened-community.ts";
import { savePage, type SaveCodes } from "#lib/server/page-save.ts";
import { refusalCode } from "#lib/server/route.ts";
import { bookmarkAction, bookmarkOf } from "#lib/server/bookmarks.ts";
import { pageSubject } from "#lib/bookmarks/subject.ts";
import { outsideAction, viewerChoicesOf } from "#lib/server/outside-content.ts";
import { COMMUNITY_TABS, tabOf, type CommunityTab } from "#lib/community-tabs.ts";
import type { Actions, PageServerLoad } from "./$types";

type Standing = Extract<Awaited<ReturnType<Accounts["communityStanding"]>>, { ok: true }>["standing"];
/** Where the viewer stands, and for one who admits people, who waits. */
const standingOf = ({ requests, ...standing }: Standing) => ({
  ...only(standing, "status", "tabs", "joinPolicy", "memberCount", "admits", "moreRequests"),
  ...(requests === undefined
    ? {}
    : { requests: requests.map((each) => only(each, "did", "handle", "lastHandle", "message")) }),
});

export const load: PageServerLoad = async ({ params, url, locals, setHeaders, cookies }) => {
  const read = await services().accounts.community(params.actor, locals.deadline);
  if (!read.ok) {
    setHeaders({ "cache-control": "no-cache" });
    error(read.code === "http.not_found" ? 404 : 503, read.code);
  }
  // During SSR, resolve() answers a path relative to the request ("../communities/x"), so compare the absolute one.
  const path = new URL(resolve("/(app)/communities/[actor=actor]", { actor: read.community.handle }), url).pathname;
  if (url.pathname !== path) redirect(301, `${path}${url.search}`);
  const accounts = services().accounts;
  const did = read.community.did;
  const member = locals.member;
  const asked = url.searchParams.get("tab");
  const [standing, bookmark, choices] = await Promise.all([
    member === undefined ? null : accounts.communityStanding(member.token, did, "read", locals.deadline),
    bookmarkOf(member, pageSubject(did), locals.deadline),
    // They are about cards, which Activity has none of.
    viewerChoicesOf(asked === "activity" ? undefined : member, locals.deadline),
  ]);
  const isMember = standing?.ok === true && standing.standing.status === "member";
  const shown: readonly CommunityTab[] = ["members", ...(standing?.ok === true ? standing.standing.tabs : [])];
  const tab: CommunityTab | "activity" = asked === "activity" ? asked : tabOf(asked, shown);
  // Reading falls back to Public, an edit does not: its cards would be saved to a page nobody asked for.
  const edits = url.searchParams.has("edit");
  const editsOther = edits && (url.searchParams.getAll("tab").length > 1 || (asked ?? "public") !== tab);
  const editing = edits && !editsOther && member !== undefined && isMember && tab !== "activity";
  const cursor = url.searchParams.get("cursor") ?? undefined;
  const membersFrom = url.searchParams.get("members") ?? undefined;
  const [cards, members, owned, activity] = await Promise.all([
    tab === "public"
      ? accounts.communityTab(did, { tab: "public" }, locals.deadline)
      : tab !== "activity" && member !== undefined && isMember
        ? accounts.communityTab(did, { tab, token: member.token }, locals.deadline)
        : null,
    member !== undefined && isMember
      ? accounts.communityMembers(member.token, did, membersFrom, locals.deadline)
      : null,
    editing ? accounts.communityTabCards(member.token, did, tab, locals.deadline) : null,
    tab === "activity" && member !== undefined && isMember
      ? accounts.communityActivity(member.token, did, cursor, locals.deadline)
      : null,
  ]);
  return {
    community: only(read.community, "did", "handle", "about"),
    self: member?.did ?? null,
    tab,
    /** Null on a role tab for anyone not in the community, who is told so, or when the tab failed to load. */
    cards: cards?.ok === true ? cards.cards : null,
    tabProblem: cards !== null && !cards.ok ? messageOf(refusalCode(cards, cookies)) : null,
    standing: standing?.ok ? standingOf(standing.standing) : null,
    /** The Activity tab's page for a member; null elsewhere, for anyone not in, or when it failed to load. */
    activity: activity?.ok
      ? {
          entries: activity.entries.map((entry) => only(entry, "kind", "did", "handle", "lastHandle", "at", "message")),
          cursor: activity.cursor ?? null,
          limited: activity.limited === true,
        }
      : null,
    activityProblem: activity !== null && !activity.ok,
    members: members?.ok ? members.members.map((each) => only(each, "did", "handle", "lastHandle", "roles")) : null,
    /** Where the next hundred members start, and whether others come before these. */
    membersNext: members?.ok ? (members.cursor ?? null) : null,
    membersEarlier: membersFrom !== undefined,
    /** The tab's cards with their keys, while an admin edits it (?edit); null otherwise. */
    editing: owned?.ok ? owned.cards : null,
    /** ?edit names another tab than the one shown, or more than one: nothing is edited. */
    editsOther,
    editProblem: owned != null && !owned.ok ? messageOf(refusalCode(owned, cookies)) : null,
    problem: standing !== null && !standing.ok ? messageOf(refusalCode(standing, cookies)) : null,
    /** The member's sign-in predates the pictures scope: the tab or its editor asks them to sign in again. */
    signInAgain: [cards, owned].some((read) => read?.ok === false && read.code === "community.tab_sign_in_again"),
    bookmark,
    /** When another site's content in the tab's cards loads for this viewer (Core's outside content gate). */
    externalContent: choices.externalContent,
    /** How a labelled card's pictures show for this viewer: shown, blurred or hidden. */
    sensitivePictures: choices.sensitivePictures,
  };
};

/** Joins the community, leaves it, or withdraws the ask; the page then shows where the member stands. */
async function change(
  { params, locals, cookies, url }: Parameters<Actions[string]>[0],
  to: "join" | "leave" | "withdraw",
) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const opened = await openedCommunity({ params, locals, url });
  if (!opened.ok) return fail(ERROR_CODES[opened.code].status, { error: messageOf(opened.code) });
  const accounts = services().accounts;
  const done =
    to === "join"
      ? await accounts.communityStanding(member.token, opened.did, "join", locals.deadline)
      : await accounts.leaveCommunity(member.token, opened.did, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code) });
  }
  return { changed: to };
}

/** Lets in, or turns down, someone who asked to join; the API refuses anyone whose roles do not admit people. */
async function answer({ params, locals, cookies, request, url }: Parameters<Actions[string]>[0], admit: boolean) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const did = (await request.formData()).get("did");
  const requester = typeof did === "string" ? did : "";
  if (!requester.startsWith("did:")) return fail(400, { error: messageOf("community.request_gone") });
  const opened = await openedCommunity({ params, locals, url });
  if (!opened.ok) return fail(ERROR_CODES[opened.code].status, { error: messageOf(opened.code) });
  const done = await services().accounts.answerJoinRequest(member.token, opened.did, requester, admit, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code) });
  }
  return { answered: admit ? "admitted" : "declined" } as const;
}

const TAB_CODES: SaveCodes = {
  invalid: "community.card_invalid",
  signInAgain: "community.tab_sign_in_again",
  unreachable: "community.unreachable",
};

/**
 * Saves the tab the editor shows (?tab), as the group; the API refuses anyone the host lets write nothing there. A
 * save that names no one tab there is, as an editor opened before the Public tab was named, is not taken for any.
 */
async function saveTab({ params, locals, request, url }: Parameters<Actions[string]>[0]) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const asked = url.searchParams.getAll("tab");
  const tab = COMMUNITY_TABS.find((each) => asked.length === 1 && each === asked[0]);
  if (tab === undefined)
    return fail(ERROR_CODES["community.changed"].status, { error: messageOf("community.changed"), save: null });
  const opened = await openedCommunity({ params, locals, url });
  if (!opened.ok) return fail(ERROR_CODES[opened.code].status, { error: messageOf(opened.code), save: null });
  return savePage(request, TAB_CODES, (documents) =>
    services().accounts.saveCommunityTab(member.token, opened.did, tab, documents, locals.deadline),
  );
}

export const actions = {
  join: (event) => change(event, "join"),
  leave: (event) => change(event, "leave"),
  withdraw: (event) => change(event, "withdraw"),
  admit: (event) => answer(event, true),
  decline: (event) => answer(event, false),
  bookmark: bookmarkAction,
  outside: outsideAction,
  save: saveTab,
} satisfies Actions;
