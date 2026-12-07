// The profile: what a member writes about themselves on their page, kept as their own sh.unset.actor.profile record.
// The member edits its display name and description; the API adds their generated avatar (./generated-avatar.ts) and
// never replaces a picture they set. The record's
// shape and limits are the lexicon's, through the code @unset-sh/lexicons generates from it (packages/lex);
// the generated validator counts graphemes and UTF-8 bytes as https://atproto.com/specs/lexicon "string" defines
// maxGraphemes and maxLength. The lexicon makes the display name optional ("Absent means readers show the
// handle"), so an emptied name removes the field rather than being refused.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { GeneratedAvatar, StoredBlob } from "./generated-avatar.ts";
import { isPlainName, isPlainText } from "./member-text.ts";

const profile = sh.unset.actor.profile;

export const PROFILE_COLLECTION = profile.$nsid;

/** The fields a member edits, each optional in the lexicon, so an empty value removes it. */
export type ProfileField = "displayName" | "description";
/** Why one field was refused: text it may not hold, or more than the lexicon allows. */
export type FieldCode = "text_invalid" | "text_too_long";
export type FieldRefusal = { readonly field: ProfileField; readonly code: FieldCode };
/** The stored record breaks the lexicon, so it is not written back under the member's name. */
export type ProfileError = "record_invalid";

/** An edit: the fields it changes, already checked. A field left out keeps what the record holds. */
export type ProfileEdit = { readonly [F in ProfileField]?: string };

/**
 * What each field may hold. A display name is one line with no bidirectional control or invisible character
 * (member-text.ts `isPlainName`); a description is printable text that may run over several lines, as the lexicon
 * keeps them.
 */
const PLAIN: Readonly<Record<ProfileField, (text: string) => boolean>> = {
  displayName: isPlainName,
  description: (text) => isPlainText(text, true),
};

/** Whether a field's value is within the lexicon's limits, as its generated validator counts graphemes and bytes. */
const fits = (field: ProfileField, value: string) =>
  profile.$safeParse({ $type: PROFILE_COLLECTION, [field]: value }).success;

/** One field from untrusted input, trimmed. An empty value means "remove it". */
export function parseField(
  field: ProfileField,
  raw: unknown,
): { ok: true; value: string } | { ok: false; code: FieldCode } {
  if (typeof raw !== "string") return { ok: false, code: "text_invalid" };
  const value = raw.trim();
  if (!PLAIN[field](value)) return { ok: false, code: "text_invalid" };
  if (!fits(field, value)) return { ok: false, code: "text_too_long" };
  return { ok: true, value };
}

/** An edit from untrusted input; the first field that fails is named, in the lexicon's order. */
export function parseEdit(raw: {
  readonly [F in ProfileField]?: unknown;
}): { ok: true; edit: ProfileEdit } | ({ ok: false } & FieldRefusal) {
  const edit: { [F in ProfileField]?: string } = {};
  for (const field of ["displayName", "description"] as const) {
    if (raw[field] === undefined) continue;
    const parsed = parseField(field, raw[field]);
    if (!parsed.ok) return { ok: false, field, code: parsed.code };
    edit[field] = parsed.value;
  }
  return { ok: true, edit };
}

/** A field's value in a stored record, or undefined. Another client may have written it, so a bad one is unset. */
export function readField(field: ProfileField, stored: unknown): string | undefined {
  const value = storedObject(stored)[field];
  if (typeof value !== "string" || value === "") return undefined;
  return PLAIN[field](value) && fits(field, value) ? value : undefined;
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
 * The record to write over `existing` (the stored value, or null for a first profile) with the edit's fields set, or
 * removed when empty. Every other field is kept as it was, createdAt too; a first profile gets `now`.
 */
export function withEdit(
  edit: ProfileEdit,
  existing: unknown,
  now: string,
): { readonly ok: true; readonly record: ProfileRecord } | { readonly ok: false; readonly code: ProfileError } {
  const stored = storedObject(existing);
  if (!definedFieldsValid(stored)) return { ok: false, code: "record_invalid" };
  const { $type: _type, ...kept } = stored;
  const fields: Record<string, unknown> = { ...kept };
  for (const [field, value] of Object.entries(edit)) {
    if (value === "") delete fields[field];
    else fields[field] = value;
  }
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  return { ok: true, record: { ...fields, $type: PROFILE_COLLECTION, createdAt } };
}

/** Whether the stored record already names a generated avatar, whatever it holds (withEdit judges that). */
export function holdsGeneratedAvatar(stored: unknown): boolean {
  return storedObject(stored).generatedAvatar !== undefined;
}

/**
 * `record` with the generated avatar, and its dark circle as `avatar` when the record has no picture: one the member
 * set is never replaced. A record that already names a generated avatar (another save got there first) is unchanged.
 */
export function withGeneratedAvatar(record: ProfileRecord, avatar: GeneratedAvatar): ProfileRecord {
  if (record.generatedAvatar !== undefined) return record;
  return { ...record, generatedAvatar: avatar, ...(record.avatar === undefined ? { avatar: avatar.circleDark } : {}) };
}

/** The lexicon's `avatar.maxSize`: a library picture's, so any picture draft can become the avatar. */
export const MAX_AVATAR_BYTES = 1_500_000;

/** A blob's CID in a record's JSON, or undefined when the value is not a blob. */
const blobLink = (value: unknown): string | undefined => {
  const ref = typeof value === "object" && value !== null ? (value as { ref?: unknown }).ref : undefined;
  const link = typeof ref === "object" && ref !== null ? (ref as { $link?: unknown }).$link : undefined;
  return typeof link === "string" ? link : undefined;
};

/**
 * The CID of the picture the member chose as their avatar, or undefined when `avatar` is absent or is the generated
 * dark circle. Any type the lexicon's `avatar` accepts is named; readers re-encode a PNG or JPEG another app wrote.
 */
export function chosenAvatar(stored: unknown): string | undefined {
  const record = storedObject(stored);
  const avatar = record.avatar;
  const link = blobLink(avatar);
  const type = (avatar as { mimeType?: unknown } | undefined)?.mimeType;
  if (link === undefined || (type !== "image/webp" && type !== "image/png" && type !== "image/jpeg")) return undefined;
  const generated = record.generatedAvatar;
  const circle =
    typeof generated === "object" && generated !== null
      ? (generated as { circleDark?: unknown }).circleDark
      : undefined;
  return link === blobLink(circle) ? undefined : link;
}

/**
 * `record` with `picture` as its avatar, or, for null, the generated dark circle back (no avatar when there is none).
 * The generated avatar itself is kept, so the member can go back to it.
 */
export function withAvatar(record: ProfileRecord, picture: StoredBlob | null): ProfileRecord {
  if (picture !== null) return { ...record, avatar: picture };
  const { avatar: _avatar, ...rest } = record;
  const generated = record.generatedAvatar as GeneratedAvatar | undefined;
  return (generated === undefined ? rest : { ...rest, avatar: generated.circleDark }) as ProfileRecord;
}
