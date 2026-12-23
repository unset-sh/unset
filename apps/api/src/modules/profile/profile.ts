// What a member writes about themselves, kept as their own sh.unset.actor.profile record. Shape and limits come from
// the generated lexicon (packages/lexicons); an emptied display name removes the field rather than being refused.
import {
  fits,
  PLAIN,
  PROFILE_COLLECTION,
  type ProfileField,
  storedObject,
  type StoredBlob,
  generatedCircle,
} from "../../shared/records/profile.ts";
import { isReservedName } from "../../shared/identity/index.ts";

/** Why one field was refused: text it may not hold, more than the lexicon allows, or a name kept for Unset's own. */
export type FieldCode = "text_invalid" | "text_too_long" | "name_reserved";
export type FieldRefusal = { readonly field: ProfileField; readonly code: FieldCode };

/** An edit: the fields it changes, already checked. A field left out keeps what the record holds. */
export type ProfileEdit = { readonly [F in ProfileField]?: string };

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

/**
 * An edit from untrusted input; the first failing field is named, in the lexicon's order. Only an official account may
 * take a reserved display name.
 */
export function parseEdit(
  raw: { readonly [F in ProfileField]?: unknown },
  official = false,
): { ok: true; edit: ProfileEdit } | ({ ok: false } & FieldRefusal) {
  const edit: { [F in ProfileField]?: string } = {};
  for (const field of ["displayName", "description"] as const) {
    if (raw[field] === undefined) continue;
    const parsed = parseField(field, raw[field]);
    if (!parsed.ok) return { ok: false, field, code: parsed.code };
    if (field === "displayName" && !official && isReservedName(parsed.value))
      return { ok: false, field, code: "name_reserved" };
    edit[field] = parsed.value;
  }
  return { ok: true, edit };
}

export type ProfileRecord = { readonly $type: "sh.unset.actor.profile"; readonly createdAt: string } & Readonly<
  Record<string, unknown>
>;

/**
 * The record to write over `existing` with the edit's fields set, or removed when empty; other fields are kept and not
 * judged. A first profile gets `now`.
 */
export function withEdit(
  edit: ProfileEdit,
  existing: unknown,
  now: string,
): { readonly ok: true; readonly record: ProfileRecord } {
  const stored = storedObject(existing);
  const { $type: _type, ...kept } = stored;
  const fields: Record<string, unknown> = { ...kept };
  for (const [field, value] of Object.entries(edit)) {
    if (value === "") delete fields[field];
    else fields[field] = value;
  }
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  return { ok: true, record: { ...fields, $type: PROFILE_COLLECTION, createdAt } };
}

/**
 * `record` with `picture` as its avatar. For null it has none, except that a record holding a generated avatar gets its
 * dark circle back, for other apps; the generated avatar itself is kept.
 */
export function withAvatar(record: ProfileRecord, picture: StoredBlob | null): ProfileRecord {
  if (picture !== null) return { ...record, avatar: picture };
  const { avatar: _avatar, ...rest } = record;
  const circle = generatedCircle(record);
  return circle === undefined ? rest : { ...rest, avatar: circle };
}
