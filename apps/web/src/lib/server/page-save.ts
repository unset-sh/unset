// The save action every card page shares: reads the editor's form, holds its body limit, and answers what the editor
// reads (src/lib/page-editor/save-flow.svelte.ts). A failed save or an ended session stays on the page.
import { fail } from "@sveltejs/kit";
import { layoutField, placesField } from "#lib/card-board/layout.ts";
import { ERROR_CODES, type ErrorCode, messageOf } from "#lib/errors/index.ts";
import type { DocumentDraft, DocumentSave, PageSave, Refusal } from "#lib/server/accounts/index.ts";
import { MAX_SAVE_BYTES } from "#lib/page-editor/limits.ts";
import { draftsOfForm, isOutdated, opOf } from "#lib/page-editor/save-form.ts";

/** The codes a page's save reads its form, a sign-in from before its scopes, and an unreachable store with. */
export type SaveCodes = {
  readonly invalid: ErrorCode;
  readonly signInAgain: ErrorCode;
  readonly unreachable: ErrorCode;
};

/** The size of `documents` as the editor's form sends them, line ends already turned to `\n`. */
function sentBytes(documents: readonly DocumentDraft[]): number {
  const body = new URLSearchParams();
  for (const document of documents) {
    body.append("op", opOf(document));
    body.append("rkey", document.rkey);
    body.append("cid", document.cid);
    body.append("key", "key" in document ? (document.key ?? "") : "");
    body.append("audience", "audience" in document ? (document.audience ?? "") : "");
    body.append("text", "text" in document ? document.text : "");
    body.append("pictures", "pictures" in document && document.pictures ? JSON.stringify(document.pictures) : "");
    body.append("layout", "layout" in document && document.layout !== undefined ? layoutField(document.layout) : "");
    body.append("from", "from" in document && document.from !== undefined ? placesField(document.from) : "");
    body.append("surface", "surface" in document && document.surface !== undefined ? document.surface : "");
    body.append("content", "content" in document ? JSON.stringify(document.content) : "");
  }
  return new TextEncoder().encode(body.toString()).length;
}

/**
 * Saves the form's cards with `write`, and answers the editor: what was saved, or why nothing was. `firstPage`: the
 * member had no page when the editor was opened.
 */
export async function savePage(
  request: Request,
  codes: SaveCodes,
  write: (
    documents: readonly DocumentDraft[],
    firstPage: boolean,
  ) => Promise<{ ok: true; save: DocumentSave } | Refusal>,
) {
  const form = await request.formData();
  if (isOutdated(form)) {
    return fail(ERROR_CODES["http.page_outdated"].status, { error: messageOf("http.page_outdated"), save: null });
  }
  const documents = draftsOfForm(form);
  if (documents === null) return fail(400, { error: messageOf(codes.invalid), save: null });
  if (sentBytes(documents) > MAX_SAVE_BYTES) {
    return fail(413, { error: messageOf("http.payload_too_large"), save: null });
  }
  const saved = await write(documents, form.get("firstPage") === "1");
  if (!saved.ok) {
    // A sign-in or a grant that ended, or one from before the save's scopes, stops the whole save: nothing was written,
    // and the page says to sign in again or to reconnect.
    const stopped = saved.sessionEnded
      ? "signed_out"
      : saved.code === "login.reconnect"
        ? "session_ended"
        : saved.code === codes.signInAgain
          ? "scope_missing"
          : undefined;
    const save: PageSave | null =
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
    return fail(saved.sessionEnded ? 401 : ERROR_CODES[saved.code].status, { error: messageOf(saved.code), save });
  }
  return {
    error:
      saved.save.stopped === "pds_unreachable"
        ? messageOf(codes.unreachable)
        : saved.save.stopped === "page_gone"
          ? messageOf("profile.page_gone")
          : null,
    save: saved.save,
  };
}
