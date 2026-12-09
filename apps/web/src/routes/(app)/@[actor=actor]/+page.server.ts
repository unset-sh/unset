// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record. The API
// says whether the page may be indexed (a public page whose member let search engines list it) and carries the
// member's search title and description once they opted in; the site's SEARCH_LISTING still has the last word
// (#lib/server/seo.ts `isSearchVisible`, hooks.server.ts).
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { AppError, ERROR_CODES, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { refusalCode } from "#lib/server/route.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import { bookmarkAction, bookmarkOf, cardBookmarksOf } from "#lib/server/bookmarks.ts";
import { pageSubject } from "#lib/bookmarks/subject.ts";
import type { Actions, PageServerLoad } from "./$types";
import { profileName, profilePath } from "#lib/profile/path.ts";
import { isReportReason } from "#lib/profile/report.ts";

const FALLBACK_DESCRIPTION = "A page on Unset.";

export const load: PageServerLoad = async ({ params, url, setHeaders, locals, depends }) => {
  depends("app:relations");
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const read = await services().accounts.publicProfile(actor, locals.deadline, locals.member?.token);
  if (!read.ok) {
    if (read.code === "http.not_found") {
      // A community's handle names a group on unset's group host, not a member: its page is its own.
      const community = await services().accounts.community(actor, locals.deadline);
      if (community.ok)
        redirect(302, resolve("/(app)/communities/[actor=actor]", { actor: community.community.handle }));
      if (community.code !== "http.not_found") error(503, "service.unavailable");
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
  const others = member?.did !== read.profile.did;
  const [relations, preferences, bookmark, cardBookmarks] = await Promise.all([
    member === undefined || member.did === read.profile.did
      ? null
      : // No answer leaves the actions out, never the page.
        services()
          .accounts.relationship(member.token, read.profile.did, locals.deadline)
          .catch(() => null),
    // When another site's player in an embed card loads for this viewer; a visitor, or no answer, clicks first.
    member === undefined || !read.cards.some((card) => card.kind === "embed")
      ? null
      : services()
          .accounts.preferences(member.token, locals.deadline)
          .catch(() => null),
    others ? bookmarkOf(member, pageSubject(read.profile.did), locals.deadline) : null,
    others && read.cards.some((card) => card.rkey !== undefined)
      ? cardBookmarksOf(member, read.profile.did, locals.deadline)
      : null,
  ]);
  locals.searchVisible = indexable;
  return {
    profile: read.profile,
    name,
    cards: read.cards,
    /** The member's look, drawn even when the page keeps its cards from this viewer. */
    style: read.style,
    restricted: read.restricted === true,
    unpublished: read.unpublished === true,
    own: member?.did === read.profile.did,
    signedIn: locals.member !== undefined,
    bookmark,
    /** The viewer's bookmarks of this page's public cards, card key to bookmark key; null shows no card buttons. */
    cardBookmarks,
    externalContent: preferences?.ok === true ? preferences.preferences.externalContent : "click",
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

/** Asks this member to accept a follow or a friendship, or withdraws or ends it; the page shows the new state. */
async function relate({ request, locals, cookies, params }: Parameters<Actions[string]>[0], kind: "follow" | "friend") {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const did = form.get("did");
  if (typeof did !== "string" || !did.startsWith("did:")) return fail(400, { error: messageOf("http.bad_request") });
  const ask = form.get("ask") === "1";
  if (kind === "friend" && ask && !(await services().limiter.consume("friendAsk", { did: `${member.did} ${did}` })).ok)
    return fail(429, { error: messageOf("http.rate_limited"), kind });
  const done = await services().accounts.relate(member.token, did, kind, ask, locals.deadline);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind });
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
    const code = refusalCode(done, event.cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind: which });
  }
  return { kind: which, on: done.on };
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
    const code = refusalCode(done, event.cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind: "report" });
  }
  return { kind: "report", reported: true };
}

/** Plays an embed card's player for this viewer: the page it answers with frames the card at this address. A POST, so
 * a link someone else crafts can never load another site's player, and hand it the viewer's address, past the cover. */
async function play({ request }: Parameters<Actions[string]>[0]) {
  const uri = (await request.formData()).get("uri");
  if (typeof uri !== "string" || uri.length > 2048 || !uri.startsWith("https://"))
    return fail(400, { error: messageOf("http.bad_request"), kind: "play" });
  return { kind: "play", play: uri };
}

/** A backend that cannot answer becomes a message on the page, as any refusal does, not an error the form cannot show. */
async function answering<T>(kind: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (cause) {
    if (!(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
    return fail(cause.status, { error: messageOf(cause.code), kind });
  }
}

export const actions: Actions = {
  follow: (event) => answering("follow", () => relate(event, "follow")),
  friend: (event) => answering("friend", () => relate(event, "friend")),
  block: (event) => answering("block", () => protect(event, "block")),
  mute: (event) => answering("mute", () => protect(event, "mute")),
  report: (event) => answering("report", () => report(event)),
  bookmark: (event) => answering("bookmark", () => bookmarkAction(event)),
  play,
};
