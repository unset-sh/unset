// The sh.unset.actor.profile record as anyone reads it: its text fields, and its two pictures. Shape and limits come from
// the generated lexicon (packages/lexicons); editing it is the profile's own (modules/profile/profile.ts).
import { sh } from "@unset-sh/lexicons";
import { isPlainName, isPlainText } from "./member-text.ts";

const profile = sh.unset.actor.profile;

export const PROFILE_COLLECTION = profile.$nsid;

/** The fields a member edits, each optional in the lexicon, so an empty value removes it. */
export type ProfileField = "displayName" | "description";
/**
 * What each field may hold: a one-line display name with no bidirectional or invisible characters (member-text.ts
 * `isPlainName`), and a printable multi-line description.
 */
export const PLAIN: Readonly<Record<ProfileField, (text: string) => boolean>> = {
  displayName: isPlainName,
  description: (text) => isPlainText(text, true),
};

/** Whether a field's value is within the lexicon's limits, as its generated validator counts graphemes and bytes. */
export const fits = (field: ProfileField, value: string) =>
  profile.$safeParse({ $type: PROFILE_COLLECTION, [field]: value }).success;

/** A field's value in a stored record, or undefined. Another client may have written it, so a bad one is unset. */
export function readField(field: ProfileField, stored: unknown): string | undefined {
  const value = storedObject(stored)[field];
  if (typeof value !== "string" || value === "") return undefined;
  return PLAIN[field](value) && fits(field, value) ? value : undefined;
}

export function storedObject(existing: unknown): Readonly<Record<string, unknown>> {
  return typeof existing === "object" && existing !== null && !Array.isArray(existing)
    ? (existing as Readonly<Record<string, unknown>>)
    : {};
}

/**
 * What of the record at a profile's place may be shown as the profile: nothing of one that says it is of another type,
 * whose fields are not a profile's. Its account is a member's all the same, and the next save makes it a profile. One
 * that names no type is read field by field, as any other. The member's deletion of a picture goes by the record itself.
 */
export function profileIn(stored: unknown): Readonly<Record<string, unknown>> {
  const record = storedObject(stored);
  return record.$type === undefined || record.$type === PROFILE_COLLECTION ? record : {};
}

/** A blob as a record's JSON names it (https://atproto.com/specs/data-model, "blob"). */
export type StoredBlob = {
  readonly $type: "blob";
  readonly ref: { readonly $link: string };
  readonly mimeType: string;
  readonly size: number;
};

/** A blob's CID in a record's JSON, or undefined when the value is not a blob. */
const blobLink = (value: unknown): string | undefined => {
  const ref = typeof value === "object" && value !== null ? (value as { ref?: unknown }).ref : undefined;
  const link = typeof ref === "object" && ref !== null ? (ref as { $link?: unknown }).$link : undefined;
  return typeof link === "string" ? link : undefined;
};

/**
 * The dark circle of a record's `generatedAvatar`, which is also its `avatar` until the member chooses a picture. Unset
 * no longer writes one, but older profiles hold it. Undefined when there is none or it names no file.
 */
export function generatedCircle(stored: unknown): StoredBlob | undefined {
  const generated = storedObject(storedObject(stored).generatedAvatar);
  return blobLink(generated.circleDark) === undefined ? undefined : (generated.circleDark as StoredBlob);
}

/**
 * The CID of the picture the member chose as their avatar, or undefined when `avatar` is absent or the generated
 * circle. Readers re-encode a PNG or JPEG another app wrote.
 */
export function chosenAvatar(stored: unknown): string | undefined {
  const record = storedObject(stored);
  const avatar = record.avatar;
  const link = blobLink(avatar);
  const type = (avatar as { mimeType?: unknown } | undefined)?.mimeType;
  if (link === undefined || (type !== "image/webp" && type !== "image/png" && type !== "image/jpeg")) return undefined;
  return link === blobLink(generatedCircle(record)) ? undefined : link;
}
