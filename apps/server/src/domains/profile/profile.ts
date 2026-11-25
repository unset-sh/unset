// The profile: what a member writes about themselves on their page, kept as their own sh.unset.actor.profile record. This
// slice edits the display name only. Adapted from Undefined6799/unset@60228f5 domains/profile/profile.ts. The record's
// shape and limits are the lexicon's, through the code @unset-sh/lexicons generates from it (packages/lexicons);
// the generated validator counts graphemes and UTF-8 bytes as https://atproto.com/specs/lexicon "string" defines
// maxGraphemes and maxLength. The lexicon makes the display name optional ("Absent means readers show the
// handle"), so unlike the old app an emptied name removes the field rather than being refused.
import { fromJson, sh } from "@unset-sh/lexicons";
import { isPlainName, isPlainText } from "./member-text.ts";

const profile = sh.unset.actor.profile;

export const PROFILE_COLLECTION = profile.$nsid;

export type ProfileError = "name_invalid" | "name_too_long" | "record_invalid";

/** Whether a display name is within the lexicon's limits, as its generated validator counts graphemes and bytes. */
const fits = (displayName: string) => profile.$safeParse({ $type: PROFILE_COLLECTION, displayName }).success;

/**
 * A display name from untrusted input: one line of printable text with no bidirectional control or invisible
 * character (member-text.ts), trimmed, within the lexicon's limits. An empty name means "remove it".
 */
export function parseDisplayName(raw: unknown): { ok: true; value: string } | { ok: false; code: ProfileError } {
  if (typeof raw !== "string") return { ok: false, code: "name_invalid" };
  const value = raw.trim();
  if (!isPlainName(value)) return { ok: false, code: "name_invalid" };
  if (!fits(value)) return { ok: false, code: "name_too_long" };
  return { ok: true, value };
}

/** The display name a stored record holds, or undefined. Another client may have written it, so a bad one is unset. */
export function readDisplayName(stored: unknown): string | undefined {
  const value = storedObject(stored).displayName;
  if (typeof value !== "string" || value === "") return undefined;
  return isPlainName(value) && fits(value) ? value : undefined;
}

function storedObject(existing: unknown): Readonly<Record<string, unknown>> {
  return typeof existing === "object" && existing !== null && !Array.isArray(existing)
    ? (existing as Readonly<Record<string, unknown>>)
    : {};
}

/**
 * The lexicon's string fields, and whether each may hold line breaks (the description keeps them, as the lexicon
 * says), typed against the generated record so a renamed field fails the type check.
 */
const STRING_FIELDS = {
  displayName: false,
  description: true,
  createdAt: false,
} as const satisfies Partial<Record<keyof sh.unset.actor.profile.Main, boolean>>;

/**
 * Whether the stored record holds what the lexicon says, checked by the generated validator (types, limits,
 * createdAt's datetime format, the avatar blob), and every string field it defines is well-formed,
 * control-free text (member-text.ts `isPlainText`), so a record another client broke is never written back under the
 * member's name. A field the lexicon does not define is kept and not judged (atproto.com/specs/lexicon,
 * "Authority and Control").
 */
function definedFieldsValid(record: Readonly<Record<string, unknown>>): boolean {
  for (const [field, multiline] of Object.entries(STRING_FIELDS)) {
    const value = record[field];
    if (typeof value === "string" && !isPlainText(value, multiline)) return false;
  }
  try {
    return profile.$safeParse(fromJson({ ...record, $type: PROFILE_COLLECTION })).success;
  } catch {
    return false;
  }
}

export type ProfileRecord = { readonly $type: "sh.unset.actor.profile"; readonly createdAt: string } & Readonly<
  Record<string, unknown>
>;

/**
 * The record to write over `existing` (the stored value, or null for a first profile) with `displayName` set, or
 * removed when empty. Every other field is kept as it was, createdAt too; a first profile gets `now`.
 */
export function withDisplayName(
  displayName: string,
  existing: unknown,
  now: string,
): { readonly ok: true; readonly record: ProfileRecord } | { readonly ok: false; readonly code: ProfileError } {
  const stored = storedObject(existing);
  if (!definedFieldsValid(stored)) return { ok: false, code: "record_invalid" };
  const { $type: _type, displayName: _old, ...kept } = stored;
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  const record: ProfileRecord = {
    ...kept,
    $type: PROFILE_COLLECTION,
    ...(displayName === "" ? {} : { displayName }),
    createdAt,
  };
  return { ok: true, record };
}
