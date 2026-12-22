// The save form as the page's action reads it: one entry per card, in parallel fields.
import { isSurface } from "@unset-sh/card-grid";
import { parseContent } from "#lib/card-board/content.ts";
import { parseLayoutField } from "#lib/card-board/layout.ts";
import type { DocumentDraft } from "#lib/server/accounts/index.ts";

/**
 * What an entry does: edit (or create) a text card, write (or create) a card's content, only restyle or place a saved
 * card, or delete it.
 */
const OPS = ["edit", "content", "restyle", "place", "delete"] as const;

/** A record key as a new card's must be (atproto.com/specs/tid). */
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

/**
 * One entry of the save form, read from its parallel fields: `op`, `rkey`, `cid`, `text`, `layout` ("" keeps the
 * stored one, else "x,y,w,h"), `surface` ("" keeps it), `content` (JSON, content entries only) and `key` (the record
 * key of a new card, "" on every other entry). Null when the fields do not make an entry of its `op`.
 */
function draftOf(fields: readonly (FormDataEntryValue | undefined)[]): DocumentDraft | null {
  const [op, rkey, cid, text, layout, surface, content, key = ""] = fields;
  if (typeof op !== "string" || typeof rkey !== "string" || typeof cid !== "string") return null;
  if (typeof text !== "string" || typeof layout !== "string" || typeof surface !== "string") return null;
  if (typeof key !== "string" || (key !== "" && (rkey !== "" || !TID.test(key)))) return null;
  const named = key === "" ? {} : { key };
  if (typeof content !== "string" || !OPS.some((known) => known === op)) return null;
  if (op === "content") {
    // A new card has no rkey and no CID yet, and its content creates it; a known card names the CID the editor opened.
    const parsed =
      (rkey === "") !== (cid === "") || text !== "" || (surface !== "" && !isSurface(surface))
        ? null
        : parseContent(content);
    if (parsed === null) return null;
    const place = layout === "" ? undefined : parseLayoutField(layout);
    if (place === null) return null;
    return {
      rkey,
      cid,
      ...named,
      content: parsed,
      ...(place === undefined ? {} : { layout: place }),
      ...(isSurface(surface) ? { surface } : {}),
    };
  }
  if (content !== "") return null;
  // A new card has no rkey and no CID yet; a known card names the CID the editor opened.
  if ((rkey === "") !== (cid === "")) return null;
  const place = layout === "" ? undefined : parseLayoutField(layout);
  if (place === null) return null;
  const placed = place === undefined ? {} : { layout: place };
  if (op === "delete") {
    return rkey !== "" && text === "" && layout === "" && surface === "" ? { rkey, cid, delete: true } : null;
  }
  if (op === "place")
    return rkey !== "" && text === "" && surface === "" ? { rkey, cid, place: true, ...placed } : null;
  if (op === "restyle")
    return rkey !== "" && text === "" && isSurface(surface) ? { rkey, cid, restyle: true, surface, ...placed } : null;
  if (text.trim() === "" || (surface !== "" && !isSurface(surface))) return null;
  return {
    rkey,
    cid,
    ...named,
    text: text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
    ...placed,
    ...(isSurface(surface) ? { surface } : {}),
  };
}

/** The `op` field of an entry, as the editor writes it and `draftsOfForm` reads it back. */
export const opOf = (entry: object): (typeof OPS)[number] =>
  "delete" in entry
    ? "delete"
    : "content" in entry
      ? "content"
      : "restyle" in entry
        ? "restyle"
        : "place" in entry
          ? "place"
          : "edit";

const FIELDS = ["op", "rkey", "cid", "text", "layout", "surface", "content"] as const;

/** Every entry of the form, in order, or null when any field is missing, repeated unevenly or not valid. */
export function draftsOfForm(data: FormData): DocumentDraft[] | null {
  const columns = FIELDS.map((field) => data.getAll(field));
  const count = columns[0]?.length ?? 0;
  if (!columns.every((values) => values.length === count)) return null;
  // A page opened before new cards had keys sends none: the API picks them.
  const keys = data.getAll("key");
  if (keys.length !== 0 && keys.length !== count) return null;
  const documents: DocumentDraft[] = [];
  for (let index = 0; index < count; index += 1) {
    const draft = draftOf([...columns, keys].map((values) => values[index]));
    if (draft === null) return null;
    documents.push(draft);
  }
  return documents;
}
