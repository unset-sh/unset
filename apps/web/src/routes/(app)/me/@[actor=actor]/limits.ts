import { graphemeCount } from "#lib/profile-limits.ts";

/** The largest save body this page accepts, in bytes. The gate (policy.ts) and the save action both hold to it. */
export const MAX_SAVE_BYTES = 24_576;

/**
 * The most characters a card's words may have: lexicon sh.unset.md.defs#document limits `text` to 20,000 graphemes,
 * which the API checks against the lexicon when it saves (apps/api save-document.ts, `card.$safeParse`).
 */
const MAX_TEXT_GRAPHEMES = 20_000;

/**
 * Room for the words in a save of that card alone: the save body less what one entry's other fields take (op, rkey,
 * cid, layout and surface, about 150 bytes URL-encoded), rounded up to leave a margin.
 */
const MAX_TEXT_FIELD_BYTES = MAX_SAVE_BYTES - 512;

/**
 * Why `text` cannot be a card's words, or null when it can. The save sends the words URL-encoded (drafts.ts
 * `saveBytes`), which binds before the lexicon's own byte limit does, so that is checked first, and is cheap.
 */
export function cardTextRefusal(text: string): string | null {
  if (new URLSearchParams({ text }).toString().length - "text=".length > MAX_TEXT_FIELD_BYTES) {
    return "This is too large to save in one card. Shorten it, or split it across cards.";
  }
  if (graphemeCount(text) > MAX_TEXT_GRAPHEMES) {
    return `This is longer than a card holds: ${MAX_TEXT_GRAPHEMES.toLocaleString("en")} characters at most.`;
  }
  return null;
}
