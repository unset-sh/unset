// Who sees a member's profile: the `visibility` of their main page (sh.unset.actor.page, key `self`). Absent means
// public, an unknown value owner-only. The choice is mirrored to the authorizer (packages/authz `profile-visibility`).
// shortcut: the tuples are not reconciled with the PDS records, so a page changed outside this app, or a failed tuple
// write, leaves the old tuple; reconcile them (#92) once another app writes sh.unset.actor.page.
import { isVisibility } from "@unset-sh/authz/visibility";
export { VISIBILITIES, type Visibility, cardVisibility, narrows } from "@unset-sh/authz/visibility";
import type { Visibility } from "@unset-sh/authz/visibility";
import { sh } from "@unset-sh/lexicons";
import type { ProfileVisibility } from "../authz/index.ts";

const page = sh.unset.actor.page;

export const PAGE_COLLECTION = page.$nsid;
/** The main page's record key, the lexicon's "self". */
export const MAIN_PAGE = "self";

/**
 * The level the authorizer records: public, signed-in or owner-only; a page for followers, friends or chosen people is
 * the member's alone there, failing closed.
 */
export const authzLevel = (visibility: Visibility): ProfileVisibility =>
  visibility === "public" || visibility === "signed-in" ? visibility : "owner-only";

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

/**
 * The page to write over `existing` with `visibility` set; cards and other fields are kept and not judged. A first page
 * gets `now`; public is written out so the choice reads the same to every app.
 */
export function withVisibility(
  visibility: Visibility,
  existing: unknown,
  now: string,
): { readonly ok: true; readonly record: PageRecord } {
  const stored = storedObject(existing);
  const { $type: _type, ...kept } = stored;
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  return { ok: true, record: { ...kept, visibility, $type: PAGE_COLLECTION, createdAt } };
}
