// The save form as the page's action reads it: one entry per card, in parallel fields.
import { isSurface } from "#lib/card-surface.ts";
import { parseLayoutField } from "#lib/page-grid.ts";
import type { DocumentDraft } from "#lib/server/accounts/index.ts";

/**
 * One entry of the save form, read from its parallel fields: `rkey`, `cid`, `text`, `layout` ("" keeps the stored one,
 * "none" removes it, else "x,y,w,h"), `surface` ("" keeps it) and `delete` ("1" deletes the card; its text, layout and
 * surface are then empty). Null when the fields do not make one.
 */
function draftOf(
  rkey: FormDataEntryValue | undefined,
  cid: FormDataEntryValue | undefined,
  text: FormDataEntryValue | undefined,
  layout: FormDataEntryValue | undefined,
  surface: FormDataEntryValue | undefined,
  remove: FormDataEntryValue | undefined,
): DocumentDraft | null {
  if (typeof rkey !== "string" || typeof cid !== "string" || typeof text !== "string") return null;
  if (typeof layout !== "string" || typeof surface !== "string" || typeof remove !== "string") return null;
  // A new card has no rkey and no CID yet; a known card names the CID the editor opened.
  if ((rkey === "") !== (cid === "")) return null;
  if (remove === "1") {
    return rkey !== "" && text === "" && layout === "" && surface === "" ? { rkey, cid, delete: true } : null;
  }
  if (remove !== "" || text.trim() === "") return null;
  const place = layout === "" ? undefined : layout === "none" ? null : parseLayoutField(layout);
  if (place === null && layout !== "none") return null;
  if (surface !== "" && !isSurface(surface)) return null;
  return {
    rkey,
    cid,
    text: text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
    ...(place === undefined ? {} : { layout: place }),
    ...(isSurface(surface) ? { surface } : {}),
  };
}

const FIELDS = ["rkey", "cid", "text", "layout", "surface", "delete"] as const;

/** Every entry of the form, in order, or null when any field is missing, repeated unevenly or not valid. */
export function draftsOfForm(data: FormData): DocumentDraft[] | null {
  const [rkeys = [], cids = [], texts = [], layouts = [], surfaces = [], deletes = []] = FIELDS.map((field) =>
    data.getAll(field),
  );
  if (![cids, texts, layouts, surfaces, deletes].every((values) => values.length === rkeys.length)) return null;
  const documents: DocumentDraft[] = [];
  for (let index = 0; index < rkeys.length; index += 1) {
    const draft = draftOf(rkeys[index], cids[index], texts[index], layouts[index], surfaces[index], deletes[index]);
    if (draft === null) return null;
    documents.push(draft);
  }
  return documents;
}
