// Who sees a member's profile: the `visibility` of their main page, the sh.unset.actor.page record under the key
// `self`. The lexicon makes the main page's choice the account's ("readers apply it to the profile's details shown
// with the page and wherever they show the account"), so it belongs to the profile here. Absent, or no page at all,
// means public; a value this version does not know means owner-only (lexicons/sh/unset/actor/page.json).
// The choice is mirrored to the authorizer (packages/authz `profile-visibility`), which the profile route asks.
// shortcut: the tuples are not reconciled with the PDS records, so a page changed outside this app, or a failed tuple
// write, leaves the old tuple; reconcile them (#92) once another app writes sh.unset.actor.page.
import { isVisibility } from "@unset-sh/authz/visibility";
export { VISIBILITIES, type Visibility, cardVisibility, narrows } from "@unset-sh/authz/visibility";
import type { Visibility } from "@unset-sh/authz/visibility";
import { fromJson, sh } from "@unset-sh/lexicons";
import type { ProfileVisibility } from "../authz/index.ts";

const page = sh.unset.actor.page;

export const PAGE_COLLECTION = page.$nsid;
/** The main page's record key, the lexicon's "self". */
export const MAIN_PAGE = "self";

/**
 * The level the authorizer records. It knows public, signed-in and owner-only; a page for followers, friends or the
 * people chosen is the member's alone there until those audiences are read from their spaces, so it fails closed.
 */
export const authzLevel = (visibility: Visibility): ProfileVisibility =>
  visibility === "public" || visibility === "signed-in" ? visibility : "owner-only";

/** The stored page breaks the lexicon, so it is not written back under the member's name. */
export type PageError = "record_invalid";

export type PageRecord = { readonly $type: "sh.unset.actor.page"; readonly createdAt: string } & Readonly<
  Record<string, unknown>
>;

function storedObject(existing: unknown): Readonly<Record<string, unknown>> {
  return typeof existing === "object" && existing !== null && !Array.isArray(existing)
    ? (existing as Readonly<Record<string, unknown>>)
    : {};
}

/** The level a stored page (or null, for none) chooses, as the lexicon reads it. */
export function readVisibility(stored: unknown): Visibility {
  const value = storedObject(stored).visibility;
  if (value === undefined) return "public";
  return isVisibility(value) ? value : "owner-only";
}

/** Whether the stored page holds what the lexicon says (the generated validator); other fields are kept, unjudged. */
function valid(record: Readonly<Record<string, unknown>>): boolean {
  try {
    return page.$safeParse(fromJson({ ...record, $type: PAGE_COLLECTION })).success;
  } catch {
    return false;
  }
}

/**
 * The page to write over `existing` (the stored value, or null for none yet) with `visibility` set. Its cards and
 * every other field are kept, createdAt too; a first page gets `now`. Public is written out rather than left absent,
 * so the member's choice reads the same to every app.
 */
export function withVisibility(
  visibility: Visibility,
  existing: unknown,
  now: string,
): { readonly ok: true; readonly record: PageRecord } | { readonly ok: false; readonly code: PageError } {
  const stored = storedObject(existing);
  if (!valid(stored)) return { ok: false, code: "record_invalid" };
  const { $type: _type, ...kept } = stored;
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  return { ok: true, record: { ...kept, visibility, $type: PAGE_COLLECTION, createdAt } };
}
