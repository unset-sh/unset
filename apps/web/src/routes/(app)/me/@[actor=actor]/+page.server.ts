// GET and POST /me/@<actor>: the signed-in member's page, and its save action (docs/site/profile-editor.md). A failed
// save or an ended session stays on the page with the words unsaved. `?view=public` previews the public read.
import { error, redirect } from "@sveltejs/kit";
import { services } from "#lib/server/compose.ts";
import { profileName, profilePath } from "#lib/profile/path.ts";
import type { Actions, PageServerLoad } from "./$types";
import { ownsPage } from "./actor.ts";
import { only } from "#lib/server/only.ts";
import { savePage, type SaveCodes } from "#lib/server/page-save.ts";
import { memberOf } from "#lib/server/route.ts";
import { viewerChoicesOf } from "#lib/server/outside-content.ts";

const PROFILE_CODES: SaveCodes = {
  invalid: "profile.invalid",
  signInAgain: "profile.sign_in_again",
  unreachable: "profile.pds_unavailable",
};

/** Who the owner can preview their page as, in the switch's order. */
const PREVIEW_AUDIENCES = ["public", "followers", "friends", "chosen", "me"] as const;

export const load: PageServerLoad = async ({ params, url, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const member = memberOf(locals);
  const asPublic = url.searchParams.get("view") === "public";
  // None of these needs another's answer; only the owner check and the redirect need the profile.
  // A preview shows what others read, so it never asks for the owner's own cards.
  const [read, page, own, look, { sensitivePictures }] = await Promise.all([
    services().accounts.profile(member.token, locals.deadline),
    services().accounts.visibility(member.token, locals.deadline),
    asPublic ? null : services().accounts.ownCards(member.token, locals.deadline),
    services().accounts.style(member.token, locals.deadline),
    viewerChoicesOf(member, locals.deadline),
  ]);
  const style = look.ok ? look.style : null;
  if (!read.ok)
    return {
      profile: null,
      name: "",
      cards: [],
      publicCards: [],
      asPublic,
      previewAs: null,
      restricted: false,
      pageLevel: null,
      style,
      sensitivePictures,
    };
  if (!ownsPage(actor, read.profile)) error(404, "http.not_found");
  // The address names the handle when it has one; the session's DID is what ownsPage checked it against.
  const path = `/me${profilePath(read.profile)}`;
  if (url.pathname !== path) redirect(303, `${path}${url.search}`);
  // Null when it could not be read: the editor says so, and never takes the page for a public one.
  const pageLevel = page.ok ? page.visibility : null;
  if (own === null) {
    // "Preview as": the API works out what that audience reads, by the rule it publishes with; a signed-out visitor
    // (the default) is the public read itself, never the owner's own.
    const wanted = url.searchParams.get("as");
    const previewAs = PREVIEW_AUDIENCES.find((audience) => audience === wanted) ?? "public";
    const shown =
      previewAs === "public"
        ? await services().accounts.publicProfile(read.profile.did, locals.deadline)
        : await services().accounts.publicProfile(read.profile.did, locals.deadline, member.token, previewAs);
    if (!shown.ok) {
      return {
        profile: null,
        name: "",
        cards: [],
        publicCards: [],
        asPublic: true,
        previewAs,
        restricted: false,
        pageLevel,
        style,
        sensitivePictures,
      };
    }
    return {
      profile: only(shown.profile, "did", "handle", "lastHandle", "displayName", "description", "avatar", "newMember"),
      name: profileName(shown.profile),
      cards: [],
      publicCards: shown.cards,
      asPublic: true,
      previewAs,
      restricted: shown.restricted === true,
      pageLevel,
      style: shown.style,
      sensitivePictures,
    };
  }
  return {
    profile: only(read.profile, "did", "cid", "handle", "displayName", "description", "avatar"),
    name: profileName(read.profile),
    cards: own.ok ? own.cards : null,
    // This sign-in may not read the member's private cards, so there is no whole page to edit.
    signInAgain: !own.ok && own.code === "profile.sign_in_again",
    versions: own.ok ? (own.versions ?? []) : [],
    noPage: own.ok && own.noPage === true,
    pageGone: own.ok && own.pageGone === true,
    picturesPublic: own.ok && own.picturesPublic === true,
    picturesStay: own.ok ? own.picturesStay : undefined,
    picturesRetried: own.ok && own.picturesRetried === true,
    publicCards: [],
    asPublic: false,
    previewAs: null,
    restricted: false,
    pageLevel,
    style,
    sensitivePictures,
  };
};

export const actions = {
  save: async ({ request, locals }) => {
    const member = memberOf(locals);
    return savePage(request, PROFILE_CODES, (documents, firstPage) =>
      services().accounts.saveDocuments(member.token, documents, locals.deadline, firstPage),
    );
  },
} satisfies Actions;
