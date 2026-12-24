// What text a member may write on their page: printable text only. Postgres jsonb refuses a NUL or lone surrogate,
// which would drop the record from the index, so the save is refused instead (index-plan.ts storable).

/** Every control character (Unicode general category Cc: C0, DEL and C1), NUL included. */
const CONTROL = /\p{Cc}/u;
/** Multi-line text keeps its line breaks (already "\n" only) and tabs; every other control is refused. */
const CONTROL_EXCEPT_LINES = /(?![\n\t])\p{Cc}/u;

/**
 * What a name may not hold, so it cannot be shown reversed or out of order or look like another name (unicode.org/reports/tr36):
 * bidirectional embeddings, overrides and isolates (U+202A..U+202E, U+2066..U+2069), and characters that draw nothing
 * (U+200B, U+2060, U+FEFF, U+00AD, U+180E and the Hangul fillers). The joiners U+200C and U+200D stay for Persian, Indic scripts and emoji.
 */
const NAME_SPOOF = /[‪-‮⁦-⁩​⁠﻿­᠎ᅟᅠㅤﾠ]/u;

/** Whether `text` holds only printable characters; `multiline` text may also hold line breaks and tabs. */
export function isPlainText(text: string, multiline: boolean): boolean {
  if (!text.isWellFormed()) return false;
  return !(multiline ? CONTROL_EXCEPT_LINES : CONTROL).test(text);
}

/** Whether `name` is plain one-line text with no bidirectional control and no invisible character. */
export function isPlainName(name: string): boolean {
  return isPlainText(name, false) && !NAME_SPOOF.test(name);
}

const NAME_UNSHOWN = new RegExp(`${CONTROL.source}|${NAME_SPOOF.source}`, "gu");

/** A name another app or an older unset stored, without what `isPlainName` refuses; empty when nothing else is in it. */
export const shownName = (name: string): string => name.replace(NAME_UNSHOWN, "").trim();

/**
 * Characters a card's words may not carry, removed when the member saves: the bidirectional embeddings, overrides and
 * isolates (U+202A..U+202E, U+2066..U+2069), which reorder text so it reads other than it is stored (unicode.org/
 * reports/tr36), and the characters that draw nothing: zero width space U+200B and zero width no-break space U+FEFF.
 * The joiners U+200C and U+200D stay, since emoji sequences, Persian and the Indic scripts need them.
 */
const INVISIBLE = /[\u202A-\u202E\u2066-\u2069\u200B\uFEFF]/gu;

/** `text` without the bidirectional controls and zero width characters of `INVISIBLE`. */
export const withoutInvisible = (text: string): string => text.replace(INVISIBLE, "");

/** `value` with every string in it (in nested objects and lists too) passed through `withoutInvisible`. */
export function withoutInvisibleDeep<T>(value: T): T {
  if (typeof value === "string") return withoutInvisible(value) as T;
  if (Array.isArray(value)) return value.map((each: unknown) => withoutInvisibleDeep(each)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, withoutInvisibleDeep(each)])) as T;
  }
  return value;
}
