// GET and POST /me/@<actor>: the signed-in member's page. Save sends changed cards, and new cards with an empty
// rkey. The answer's rkey and CID are what the editor stores. A session that ended stays on the page.
import { error, fail } from "@sveltejs/kit";
import { ERROR_CODES, messageOf } from "#lib/errors/index.ts";
import type { DocumentSave, OwnedDocument } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import type { Member } from "#lib/server/sign-in/session.ts";
import { profileName } from "../../../(public)/@[actor]/path.ts";
import type { Actions, PageServerLoad } from "./$types";
import { ownsPage } from "./actor.ts";

const MAX_BODY = 24_576;

function memberOf(locals: App.Locals): Member {
  if (locals.member === undefined) throw new Error("own page: reached without a session");
  return locals.member;
}

export const load: PageServerLoad = async ({ params, url, locals }) => {
  const actor = params.actor;
  if (actor === undefined || actor === "") error(404, "http.not_found");
  const member = memberOf(locals);
  const read = await services().accounts.profile(member.token, locals.deadline);
  if (!read.ok)
    return {
      profile: null,
      name: "",
      documents: [],
      publicDocuments: [],
      asPublic: false,
      error: messageOf(read.code),
    };
  if (!ownsPage(actor, read.profile)) error(404, "http.not_found");
  const asPublic = url.searchParams.get("view") === "public";
  if (asPublic) {
    const shown = await services().accounts.publicProfile(read.profile.did, locals.deadline);
    return {
      profile: read.profile,
      name: profileName(read.profile),
      documents: [],
      publicDocuments: shown.ok ? shown.documents.map((document) => document.text) : [],
      asPublic: true,
      error: shown.ok ? null : messageOf(shown.code),
    };
  }
  const page = await services().accounts.ownDocuments(member.token, locals.deadline);
  return {
    profile: read.profile,
    name: profileName(read.profile),
    documents: page.ok ? page.documents : [],
    publicDocuments: [],
    asPublic: false,
    error: page.ok ? null : messageOf(page.code),
  };
};

export const actions = {
  save: async ({ request, locals }) => {
    const member = memberOf(locals);
    const data = await request.formData();
    const rkeys = data.getAll("rkey");
    const cids = data.getAll("cid");
    const texts = data.getAll("text");
    if (rkeys.length !== cids.length || rkeys.length !== texts.length) {
      return fail(400, { error: messageOf("profile.invalid"), save: null });
    }
    const documents: OwnedDocument[] = [];
    for (let index = 0; index < rkeys.length; index += 1) {
      const rkey = rkeys[index];
      const cid = cids[index];
      const text = texts[index];
      if (typeof rkey !== "string" || typeof cid !== "string" || typeof text !== "string" || text.trim() === "") {
        return fail(400, { error: messageOf("profile.invalid"), save: null });
      }
      if (rkey !== "" && cid === "") return fail(400, { error: messageOf("profile.invalid"), save: null });
      documents.push({ rkey, cid, text: text.replaceAll("\r\n", "\n").replaceAll("\r", "\n") });
    }
    const body = new URLSearchParams();
    for (const document of documents) {
      body.append("rkey", document.rkey);
      body.append("cid", document.cid);
      body.append("text", document.text);
    }
    if (new TextEncoder().encode(body.toString()).length > MAX_BODY) {
      return fail(413, { error: messageOf("http.payload_too_large"), save: null });
    }
    const saved = await services().accounts.saveDocuments(member.token, documents, locals.deadline);
    if (!saved.ok) {
      const save: DocumentSave | null = saved.sessionEnded
        ? {
            saved: [],
            conflicts: [],
            refused: [],
            unsaved: documents.map((document) => document.rkey),
            stopped: "session_ended",
          }
        : null;
      return fail(saved.sessionEnded ? 401 : ERROR_CODES[saved.code].status, {
        error: messageOf(saved.code),
        save,
      });
    }
    return { error: null, save: saved.save };
  },
} satisfies Actions;
