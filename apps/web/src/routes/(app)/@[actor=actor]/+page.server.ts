// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record. The API
// says whether the page may be indexed (a public page whose member let search engines list it) and carries the
// member's search title and description once they opted in; the site's SEARCH_LISTING still has the last word
// (#lib/server/seo.ts `isSearchVisible`, hooks.server.ts).
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import { services } from "#lib/server/compose.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import type { Actions, PageServerLoad } from "./$types";
import { profileName, profilePath } from "#lib/profile/path.ts";
import { isReportReason } from "#lib/profile/report.ts";

const FALLBACK_DESCRIPTION = "A profile on unset.";

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const read = await services().accounts.publicProfile(actor, locals.deadline, locals.member?.token);
  if (!read.ok) {
    if (read.code === "http.not_found") {
      setHeaders({ "cache-control": "no-cache" });
      error(404, "http.not_found");
    }
    error(503, "service.unavailable");
  }
  const path = profilePath(read.profile);
  if (url.pathname !== path) redirect(301, path);
  const name = profileName(read.profile);
  const indexable = read.restricted !== true && read.search.indexable;
  // The viewer's follow and friendship with this member, for the header's actions; none signed out or on their own.
  const member = locals.member;
  const relations =
    member === undefined || member.did === read.profile.did
      ? null
      : // No answer leaves the actions out, never the page.
        await services()
          .accounts.relationship(member.token, read.profile.did, locals.deadline)
          .catch(() => null);
  locals.searchVisible = indexable;
  const community = await communityOf(read.profile.did, locals.member, locals.deadline);
  const tab = community !== null && community.viewerRole !== null && url.searchParams.get("tab") === "members";
  return {
    community,
    viewerDid: locals.member?.did ?? "",
    tab: tab ? ("members" as const) : ("overview" as const),
    profile: read.profile,
    name,
    cards: read.cards,
    restricted: read.restricted === true,
    signedIn: locals.member !== undefined,
    relations: relations?.ok
      ? { follow: relations.follow, friend: relations.friend, blocked: relations.blocked, muted: relations.muted }
      : null,
    seo: publicPageSeo(
      {
        path,
        title: read.search.title ?? name,
        description: read.search.description ?? (read.profile.description?.trim() || FALLBACK_DESCRIPTION),
        searchVisible: indexable,
        type: "profile",
      },
      config,
    ),
  };
};

/** How many people a community lists for its page, each with their public profile. */
// shortcut: the first 50 members only, each read one by one; page them when communities grow past that.
const MEMBERS_SHOWN = 50;

/**
 * The community this account is, when unset holds it as one: its member count, and for a signed-in member their role
 * and the members with their public profiles. Null for any other account, or when communities cannot be reached.
 */
async function communityOf(
  did: string,
  viewer: { readonly did: string; readonly token: string } | undefined,
  deadline: AbortSignal,
) {
  const summary = await services()
    .accounts.community(did, deadline)
    .catch(() => null);
  if (summary === null || !summary.ok) return null;
  const listed =
    viewer === undefined
      ? null
      : await services()
          .accounts.communityMembers(viewer.token, did, deadline)
          .catch(() => null);
  if (listed === null || !listed.ok) return { count: summary.members, viewerRole: null, members: [] };
  const members = await Promise.all(
    listed.members.slice(0, MEMBERS_SHOWN).map(async (member) => {
      const read = await services()
        .accounts.publicProfile(member.did, deadline)
        .catch(() => null);
      const profile = read?.ok ? read.profile : { did: member.did };
      return {
        ...member,
        name: profileName(profile),
        handle: profile.handle,
        description: profile.description,
        avatar: profile.avatar,
      };
    }),
  );
  return {
    count: summary.members,
    viewerRole: listed.members.find((m) => m.did === viewer?.did)?.role ?? null,
    members,
  };
}

/** Asks this member to accept a follow or a friendship, or withdraws or ends it; the page shows the new state. */
async function relate({ request, locals, cookies, params }: Parameters<Actions[string]>[0], kind: "follow" | "friend") {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const did = form.get("did");
  if (typeof did !== "string" || !did.startsWith("did:")) return fail(400, { error: messageOf("http.bad_request") });
  const done = await services().accounts.relate(member.token, did, kind, form.get("ask") === "1", locals.deadline);
  if (!done.ok) {
    if (done.sessionEnded) {
      dropCookie(cookies, "session");
      redirect(303, withErrorParam("/login", done.code));
    }
    return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code), kind });
  }
  return { kind, state: done.state, actor: params.actor };
}

/** The member, and the account a form names; a missing session goes to sign-in, a bad DID is a 400. */
async function target({ request, locals }: Parameters<Actions[string]>[0]) {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const did = form.get("did");
  return { member, form, did: typeof did === "string" && did.startsWith("did:") ? did : undefined };
}

/** Blocks or mutes this member (`on=1`), or lifts it. */
async function protect(event: Parameters<Actions[string]>[0], which: "block" | "mute") {
  const { member, form, did } = await target(event);
  if (did === undefined) return fail(400, { error: messageOf("http.bad_request") });
  const on = form.get("on") === "1";
  const done = await services().accounts.setSafety(member.token, did, which, on, event.locals.deadline);
  if (!done.ok) {
    if (done.sessionEnded) {
      dropCookie(event.cookies, "session");
      redirect(303, withErrorParam("/login", done.code));
    }
    return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code), kind: which });
  }
  return { kind: which, on: done.on };
}

/** Changes a community member's role, removes them (`role=remove`), or leaves when they are the caller. */
async function member(event: Parameters<Actions[string]>[0]) {
  const { member, form, did } = await target(event);
  const community = form.get("community");
  const role = form.get("role");
  if (did === undefined || typeof community !== "string" || !community.startsWith("did:"))
    return fail(400, { error: messageOf("http.bad_request"), kind: "member" });
  const next =
    role === "remove" ? null : role === "member" || role === "moderator" || role === "admin" ? role : undefined;
  if (next === undefined) return fail(400, { error: messageOf("http.bad_request"), kind: "member" });
  const done = await services().accounts.setCommunityMember(member.token, community, did, next, event.locals.deadline);
  if (!done.ok) {
    if (done.sessionEnded) {
      dropCookie(event.cookies, "session");
      redirect(303, withErrorParam("/login", done.code));
    }
    return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code), kind: "member" });
  }
  return { kind: "member" as const, changed: did };
}

/** Reports this member to unset's moderators. */
async function report(event: Parameters<Actions[string]>[0]) {
  const { member, form, did } = await target(event);
  const reason = form.get("reason");
  const details = form.get("details");
  if (did === undefined || !isReportReason(reason) || typeof details !== "string")
    return fail(400, { error: "Choose what is wrong.", kind: "report" });
  if (details.length > 2000) return fail(400, { error: "Keep the details under 2000 characters.", kind: "report" });
  const done = await services().accounts.report(
    member.token,
    did,
    reason,
    details.trim() || undefined,
    event.locals.deadline,
  );
  if (!done.ok) {
    if (done.sessionEnded) {
      dropCookie(event.cookies, "session");
      redirect(303, withErrorParam("/login", done.code));
    }
    return fail(ERROR_CODES[done.code].status, { error: messageOf(done.code), kind: "report" });
  }
  return { kind: "report", reported: true };
}

export const actions: Actions = {
  follow: (event) => relate(event, "follow"),
  friend: (event) => relate(event, "friend"),
  block: (event) => protect(event, "block"),
  mute: (event) => protect(event, "mute"),
  report,
  member,
};
