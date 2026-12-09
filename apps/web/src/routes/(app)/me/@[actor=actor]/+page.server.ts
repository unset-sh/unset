// GET and POST /me/@<actor>: the signed-in member's page, every card of every kind. Save sends changed text cards, new
// cards with an empty rkey, the content of cards whose items changed, restyled and deleted cards and, after a move, a place for every other card, in reading order, with each card's place on the grid
// and surface when they changed. A save that succeeds reloads the cards, and their rkeys and CIDs are what the editor
// stores next. A save that fails, or a session that ended, stays on the page with the words unsaved. `?view=public`
// previews the public read.
import { error, fail, redirect } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import { layoutField } from "#lib/card-board/layout.ts";
import type { DocumentSave } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { profileName, profilePath } from "#lib/profile/path.ts";
import type { Actions, PageServerLoad } from "./$types";
import { ownsPage } from "./actor.ts";
import { MAX_SAVE_BYTES } from "./limits.ts";
import { draftsOfForm, opOf } from "./save-form.ts";
import { memberOf } from "#lib/server/route.ts";

/** Who the owner can preview their page as, in the switch's order. */
const PREVIEW_AUDIENCES = ["public", "followers", "friends", "chosen", "me"] as const;

export const load: PageServerLoad = async ({ params, url, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const member = memberOf(locals);
  const asPublic = url.searchParams.get("view") === "public";
  // None of these needs another's answer; only the owner check and the redirect need the profile.
  const [read, page, own, look] = await Promise.all([
    services().accounts.profile(member.token, locals.deadline),
    services().accounts.visibility(member.token, locals.deadline),
    services().accounts.ownCards(member.token, locals.deadline),
    services().accounts.style(member.token, locals.deadline),
  ]);
  const style = look.ok ? look.style : null;
  if (!read.ok)
    return {
      profile: null,
      name: "",
      cards: [],
      publicCards: [],
      asPublic: false,
      previewAs: null,
      restricted: false,
      pageLevel: "public" as const,
      style,
      error: messageOf(read.code),
    };
  if (!ownsPage(actor, read.profile)) error(404, "http.not_found");
  // The address names the handle when it has one; the session's DID is what ownsPage checked it against.
  const path = `/me${profilePath(read.profile)}`;
  if (url.pathname !== path) redirect(303, `${path}${url.search}`);
  const pageLevel = page.ok ? page.visibility : "public";
  if (asPublic) {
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
        error: messageOf(shown.code),
      };
    }
    return {
      profile: shown.profile,
      name: profileName(shown.profile),
      cards: [],
      publicCards: shown.cards,
      asPublic: true,
      previewAs,
      restricted: shown.restricted === true,
      pageLevel,
      style: shown.style,
      error: null,
    };
  }
  return {
    profile: read.profile,
    name: profileName(read.profile),
    cards: own.ok ? own.cards : [],
    publicCards: [],
    asPublic: false,
    previewAs: null,
    restricted: false,
    pageLevel,
    style,
    error: own.ok ? null : messageOf(own.code),
  };
};

export const actions = {
  save: async ({ request, locals }) => {
    const member = memberOf(locals);
    const documents = draftsOfForm(await request.formData());
    if (documents === null) return fail(400, { error: messageOf("profile.invalid"), save: null });
    // The body as the editor would send these entries, line ends already turned to `\n`.
    const body = new URLSearchParams();
    for (const document of documents) {
      body.append("op", opOf(document));
      body.append("rkey", document.rkey);
      body.append("cid", document.cid);
      body.append("text", "text" in document ? document.text : "");
      body.append("layout", "layout" in document && document.layout !== undefined ? layoutField(document.layout) : "");
      body.append("surface", "surface" in document && document.surface !== undefined ? document.surface : "");
      body.append("content", "content" in document ? JSON.stringify(document.content) : "");
    }
    if (new TextEncoder().encode(body.toString()).length > MAX_SAVE_BYTES) {
      return fail(413, { error: messageOf("http.payload_too_large"), save: null });
    }
    const saved = await services().accounts.saveDocuments(member.token, documents, locals.deadline);
    if (!saved.ok) {
      // A sign-in that ended, or one from before pictures could be added, stops the whole save: nothing was written,
      // and the page says to sign in again.
      const stopped = saved.sessionEnded
        ? "session_ended"
        : saved.code === "profile.sign_in_again"
          ? "scope_missing"
          : undefined;
      const save: DocumentSave | null =
        stopped === undefined
          ? null
          : {
              saved: [],
              deleted: [],
              conflicts: [],
              refused: [],
              unsaved: documents.map((document, index) => ({ rkey: document.rkey, index })),
              stopped,
            };
      return fail(saved.sessionEnded ? 401 : ERROR_CODES[saved.code].status, {
        error: messageOf(saved.code),
        save,
      });
    }
    return {
      error: saved.save.stopped === "pds_unreachable" ? messageOf("profile.pds_unavailable") : null,
      save: saved.save,
    };
  },
} satisfies Actions;
