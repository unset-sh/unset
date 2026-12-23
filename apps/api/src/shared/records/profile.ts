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

/** The lexicon's known value for how the pictures were drawn. */
export const AVATAR_SCHEME = "ascii-framed-v1";

/** The four pictures, by the lexicon's field names: both shapes, both themes. */
type Picture = "circleDark" | "circleLight" | "squareDark" | "squareLight";
export type Pictures<T> = { readonly [P in Picture]: T };

/** A blob as a record's JSON names it (https://atproto.com/specs/data-model, "blob"). */
export type StoredBlob = {
  readonly $type: "blob";
  readonly ref: { readonly $link: string };
  readonly mimeType: string;
  readonly size: number;
};

/** `generatedAvatar` as the record holds it. */
export type GeneratedAvatar = { readonly scheme: typeof AVATAR_SCHEME } & Pictures<StoredBlob>;

/** The lexicon's `avatar.maxSize`: a library picture's, so any picture draft can become the avatar. */
export const MAX_AVATAR_BYTES = 1_500_000;

/** A blob's CID in a record's JSON, or undefined when the value is not a blob. */
const blobLink = (value: unknown): string | undefined => {
  const ref = typeof value === "object" && value !== null ? (value as { ref?: unknown }).ref : undefined;
  const link = typeof ref === "object" && ref !== null ? (ref as { $link?: unknown }).$link : undefined;
  return typeof link === "string" ? link : undefined;
};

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
  const generated = record.generatedAvatar;
  const circle =
    typeof generated === "object" && generated !== null
      ? (generated as { circleDark?: unknown }).circleDark
      : undefined;
  return link === blobLink(circle) ? undefined : link;
}
