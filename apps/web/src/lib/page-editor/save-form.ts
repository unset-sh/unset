// The save form as the page's action reads it: one entry per card, in parallel fields.
import { isVisibility } from "@unset-sh/authz/visibility";
import { isSurface } from "@unset-sh/card-grid";
import { parseContent } from "#lib/card-board/content.ts";
import { parseLayoutField, parsePlacesField } from "#lib/card-board/layout.ts";
import type { PictureVersion } from "./drafts.ts";
import type { DocumentDraft } from "#lib/server/accounts/index.ts";
import { newRecordKey } from "../record-key.ts";

/**
 * What an entry does: edit (or create) a text card, write (or create) a card's content, only restyle or place a saved
 * card, or delete it.
 */
const OPS = ["edit", "content", "restyle", "place", "delete"] as const;

/** A record key as a new card's must be (atproto.com/specs/tid). */
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

const CID = /^b[a-z2-7]{7,255}$/;

/** The `pictures` field: a list of `{uri, cid}` and nothing else; null when it is anything else. */
function parseVersions(field: string): PictureVersion[] | null {
  let list: unknown;
  try {
    list = JSON.parse(field);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > 100) return null;
  const versions: PictureVersion[] = [];
  for (const each of list as unknown[]) {
    if (typeof each !== "object" || each === null || Object.keys(each).length !== 2) return null;
    const { uri, cid } = each as Partial<Record<string, unknown>>;
    if (typeof uri !== "string" || !uri.startsWith("at://") || uri.length > 512) return null;
    if (typeof cid !== "string" || !CID.test(cid)) return null;
    versions.push({ uri, cid });
  }
  return versions;
}

/**
 * One entry of the save form, read from its parallel fields: `op`, `rkey`, `cid`, `text`, `layout` ("" keeps the
 * stored one, else "x,y,w,h"), `surface` ("" keeps it), `content` (JSON, content entries only), `key` (the record
 * key of a new card, "" on every other entry), `from` (where the editor may find a card it moves, layout.ts
 * `placesField`, "" when it says nothing) and `audience` (whom the editor showed as reading what an edit or content
 * entry writes, "" when it says nothing) and
 * `pictures` (JSON, the versions of the pictures an edit's text shows, "" when it says nothing). Null when the fields do not make an entry of its `op`.
 */
function draftOf(fields: readonly (FormDataEntryValue | undefined)[]): DocumentDraft | null {
  const [op, rkey, cid, text, layout, surface, content, sentKey, audience = "", from = "", pictures = ""] = fields;
  // The API takes no new card without its key. Only a form from before cards had one names none at all.
  const key = sentKey ?? (rkey === "" && (op === "edit" || op === "content") ? newRecordKey() : "");
  if (typeof op !== "string" || typeof rkey !== "string" || typeof cid !== "string") return null;
  if (typeof text !== "string" || typeof layout !== "string" || typeof surface !== "string") return null;
  if (typeof key !== "string" || (key !== "" && (rkey !== "" || !TID.test(key)))) return null;
  if (rkey === "" && key === "") return null;
  if (audience !== "" && !(isVisibility(audience) && (op === "edit" || op === "content"))) return null;
  if (typeof from !== "string" || (from !== "" && (layout === "" || rkey === ""))) return null;
  const places = from === "" ? undefined : parsePlacesField(from);
  if (places === null) return null;
  const known = places === undefined ? {} : { from: places };
  const named = { ...(key === "" ? {} : { key }), ...(isVisibility(audience) ? { audience } : {}) };
  if (typeof content !== "string" || !OPS.some((each) => each === op)) return null;
  if (typeof pictures !== "string" || (pictures !== "" && op !== "edit")) return null;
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
      ...(place === undefined ? {} : { layout: place, ...known }),
      ...(isSurface(surface) ? { surface } : {}),
    };
  }
  if (content !== "") return null;
  const versions = pictures === "" ? undefined : parseVersions(pictures);
  // A new card has no rkey and no CID yet; a known card names the CID the editor opened.
  if ((rkey === "") !== (cid === "")) return null;
  const place = layout === "" ? undefined : parseLayoutField(layout);
  if (place === null) return null;
  const placed = place === undefined ? {} : { layout: place, ...known };
  if (op === "delete") {
    return rkey !== "" && text === "" && layout === "" && surface === "" ? { rkey, cid, delete: true } : null;
  }
  if (op === "place")
    return rkey !== "" && text === "" && surface === "" ? { rkey, cid, place: true, ...placed } : null;
  if (op === "restyle")
    return rkey !== "" && text === "" && isSurface(surface) ? { rkey, cid, restyle: true, surface, ...placed } : null;
  if (versions === null || text.trim() === "" || (surface !== "" && !isSurface(surface))) return null;
  return {
    rkey,
    cid,
    ...named,
    text: text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
    ...(versions === undefined ? {} : { pictures: versions }),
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
  // A page opened before new cards had keys sends none: they get one here. One opened before entries named an audience
  // names none: the API then takes the words for the member's own eyes. One opened before entries said where a moved card
  // was says nothing: the API then places it wherever it is. One opened before texts named the versions of their pictures
  // names none: the API then refuses a picture the card does not have any more.
  const added = ["key", "audience", "from", "pictures"].map((field) => data.getAll(field));
  if (!added.every((values) => values.length === 0 || values.length === count)) return null;
  const documents: DocumentDraft[] = [];
  for (let index = 0; index < count; index += 1) {
    const draft = draftOf([...columns, ...added].map((values) => values[index]));
    if (draft === null) return null;
    documents.push(draft);
  }
  return documents;
}
