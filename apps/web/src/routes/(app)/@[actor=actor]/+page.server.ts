// GET /@<actor>: the public profile from the AT Protocol identity resolver and the account's profile record. The API
// says whether the page may be indexed (a public page whose member let search engines list it) and carries the
// member's search title and description once they opted in; the site's SEARCH_LISTING still has the last word
// (#lib/server/seo.ts `isSearchVisible`, hooks.server.ts).
import { error, fail, redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { ERROR_CODES, type ErrorCode, isUnanswered, messageOf, withErrorParam } from "#lib/errors/index.ts";
import { services } from "#lib/server/compose.ts";
import { againIn } from "#lib/again-in.ts";
import { extrasDeadline } from "#lib/server/extras.ts";
import { only } from "#lib/server/only.ts";
import { refusalCode } from "#lib/server/route.ts";
import { config } from "#lib/server/runtime.ts";
import { publicPageSeo } from "#lib/server/seo.ts";
import { bookmarkAction, pageBookmarksOf } from "#lib/server/bookmarks.ts";
import { cardSubject, pageSubject } from "#lib/bookmarks/subject.ts";
import { OUTSIDE_DEFAULT } from "#lib/outside-content/choice.ts";
import { SENSITIVE_DEFAULT } from "#lib/image-library/sensitive.ts";
import { outsideAction, viewerChoicesOf } from "#lib/server/outside-content.ts";
import type { Actions, PageServerLoad } from "./$types";
import { profileName, profilePath } from "#lib/profile/path.ts";
import { isReportReason } from "#lib/profile/report.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { ownsPage } from "../me/@[actor=actor]/actor.ts";

const SIGN_IN_HELPS: ReadonlySet<ErrorCode> = new Set(["login.reconnect", "graph.sign_in_again"]);
const FALLBACK_DESCRIPTION = "A page on unset.";

/** Whether `actor` is the member's own address and they have no profile yet, which setup makes. */
async function lacksProfile(actor: string, member: Member, deadline: AbortSignal): Promise<boolean> {
  const own = await services()
    .accounts.profile(member.token, deadline)
    .catch(() => null);
  return own?.ok === true && own.profile.cid === "" && ownsPage(actor, own.profile);
}

export const load: PageServerLoad = async ({ params, url, setHeaders, locals, depends }) => {
  depends("app:relations");
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const read = await services().accounts.publicProfile(actor, locals.deadline, locals.member?.token);
  if (!read.ok) {
    if (read.code === "http.not_found") {
      if (locals.member !== undefined && (await lacksProfile(actor, locals.member, locals.deadline)))
        redirect(303, resolve("/setup"));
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
  const deadline = extrasDeadline(locals.deadline);
  const own = !others;
  const cards = read.cards.flatMap((card) => cardSubject(read.profile.did, card) ?? []);
  // As the viewer reads the page now: in its owner's space when it is shared, so its bookmark means that copy.
  const pageAddress = read.address ?? pageSubject(read.profile.did);
  // A bookmark opened from the member's list, by its key: the address says too much for a link.
  const opening = url.searchParams.get("bookmark");
  const [relations, choices, bookmarks] = await Promise.all([
    member === undefined || member.did === read.profile.did
      ? null
      : // Without an answer the page is shown without its cards: only this says whether the viewer blocked its owner.
        services()
          .accounts.relationship(member.token, read.profile.did, deadline)
          .catch(() => null),
    // When another site's player in an embed card loads, and how a labelled card's pictures show, for this viewer.
    read.cards.some((card) => card.kind === "embed" || ("labels" in card && card.labels !== undefined))
      ? viewerChoicesOf(member, deadline)
      : { externalContent: OUTSIDE_DEFAULT, sensitivePictures: SENSITIVE_DEFAULT },
    own && opening === null
      ? null
      : pageBookmarksOf(member, read.profile.did, [pageAddress, ...cards], opening, deadline),
  ]);
  // Exactly the address that was saved, so one moved to other readers, or made public, is gone like a deleted one.
  const blocked = relations?.ok === true && relations.blocked;
  const relationsUnread = member !== undefined && others && relations?.ok !== true;
  const hidden = blocked || relationsUnread;
  const shown = hidden ? [] : [...cards, read.address];
  // What tells of the cards goes with them: their addresses, and that some have labels or players.
  const seen = hidden
    ? {
        cards: [],
        pageAddress: pageSubject(read.profile.did),
        bookmarks: null,
        externalContent: OUTSIDE_DEFAULT,
        sensitivePictures: SENSITIVE_DEFAULT,
      }
    : {
        cards: read.cards,
        pageAddress,
        /** The viewer's bookmark buttons for this page and its cards, by what each saves; null shows none. */
        bookmarks: own ? null : (bookmarks?.states ?? null),
        externalContent: choices.externalContent,
        sensitivePictures: choices.sensitivePictures,
      };
  locals.searchVisible = indexable;
  return {
    profile: only(read.profile, "did", "handle", "lastHandle", "displayName", "description", "avatar"),
    name,
    ...seen,
    /** The member's look, drawn even when the page keeps its cards from this viewer. */
    style: read.style,
    restricted: read.restricted === true,
    unpublished: read.unpublished === true,
    own,
    /** How many of the member's own cards could not be shown; the API says it to them alone. */
    leftOut: read.leftOut ?? 0,
    signedIn: locals.member !== undefined,
    /** The member opened a bookmark, and their bookmarks could not be read to say what it names. */
    openedUnread: opening !== null && member !== undefined && bookmarks === null,
    /** The member opened a bookmark, and what it names is not on the page they are shown now. */
    openedGone:
      !relationsUnread &&
      opening !== null &&
      bookmarks !== null &&
      (bookmarks.opened === null || !shown.includes(bookmarks.opened)),
    relations: relations?.ok
      ? {
          follow: relations.follow,
          friend: relations.friend,
          friendship: relations.friendship,
          blocked: relations.blocked,
          muted: relations.muted,
        }
      : null,
    /** The viewer's side could not be read, so neither can whether they blocked this member. */
    relationsUnread,
    /** What helps, when that is to sign in again and not to wait. */
    relationsProblem:
      relations?.ok === false && SIGN_IN_HELPS.has(relations.code) ? messageOf(relations.code) : undefined,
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

/** The longest name the API has for a friendship: an ID of 128 characters, and whose request it is. */
const MAX_FRIENDSHIP = 135;

/** Asks this member to accept a follow or a friendship, or withdraws or ends it; the page shows the new state. */
async function relate({ request, locals, cookies, params }: Parameters<Actions[string]>[0], kind: "follow" | "friend") {
  const member = locals.member;
  if (member === undefined) redirect(303, withErrorParam("/login", "login.session_ended"));
  const form = await request.formData();
  const did = form.get("did");
  if (typeof did !== "string" || !did.startsWith("did:")) return fail(400, { error: messageOf("http.bad_request") });
  const ask = form.get("ask") === "1";
  // Which friendship the page showed: an old page ends no newer one.
  const friendship = form.get("friendship") ?? undefined;
  if (
    friendship !== undefined &&
    (typeof friendship !== "string" || friendship === "" || friendship.length > MAX_FRIENDSHIP)
  )
    return fail(400, { error: messageOf("http.bad_request") });
  if (kind === "friend" && ask) {
    const counted = await services().limiter.consume("friendAsk", { did: `${member.did} ${did}` });
    // Hours, not the moment that other limits last.
    if (!counted.ok)
      return fail(429, {
        error: `You've sent this person as many requests as you can for now. You can send another ${againIn(counted.retryAfterS)}.`,
        kind,
      });
  }
  // An old form that does not say it ends nothing: the page reads again what there is.
  if (kind === "friend" && !ask && friendship === undefined) {
    const changed = "graph.friendship_changed";
    return fail(ERROR_CODES[changed].status, { error: messageOf(changed), kind });
  }
  const done = await services().accounts.relate(member.token, did, kind, ask, locals.deadline, friendship);
  if (!done.ok) {
    const code = refusalCode(done, cookies);
    return fail(ERROR_CODES[code].status, { error: messageOf(code), kind });
  }
  return {
    kind,
    state: done.state,
    waiting: done.waiting === true,
    friendship: done.friendship,
    actor: params.actor,
  };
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
  return { kind: which, on: done.on, waiting: done.waiting === true };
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
    return fail(ERROR_CODES[code].status, {
      error: messageOf(code),
      kind: "report",
      refused: code === "report.refused",
    });
  }
  return { kind: "report", reported: true };
}

/** A backend that cannot answer becomes a message on the page, as any refusal does, not an error the form cannot show. */
async function answering<T>(kind: string, run: () => Promise<T>) {
  try {
    return await run();
  } catch (cause) {
    if (!isUnanswered(cause)) throw cause;
    return fail(cause.status, { error: messageOf(cause.code), kind });
  }
}

export const actions = {
  follow: (event) => answering("follow", () => relate(event, "follow")),
  friend: (event) => answering("friend", () => relate(event, "friend")),
  block: (event) => answering("block", () => protect(event, "block")),
  mute: (event) => answering("mute", () => protect(event, "mute")),
  report: (event) => answering("report", () => report(event)),
  bookmark: (event) => answering("bookmark", () => bookmarkAction(event)),
  outside: outsideAction,
} satisfies Actions;
