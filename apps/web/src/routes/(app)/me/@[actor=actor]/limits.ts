import { graphemeCount } from "#lib/profile-limits.ts";
import { sentText } from "./drafts.ts";

/** The largest save body this page accepts, in bytes. The gate (policy.ts) and the save action both hold to it. */
export const MAX_SAVE_BYTES = 24_576;

/**
 * The most characters a card's words may have: lexicon sh.unset.md.defs#document limits `text` to 20,000 graphemes,
 * which the API checks against the lexicon when it saves (apps/api save-document.ts, `card.$safeParse`).
 */
export const MAX_TEXT_GRAPHEMES = 20_000;

/**
 * Room for one card's words in a save that holds only that card: the save body less what one entry's other fields
 * take (op, rkey, cid, layout and surface, about 150 bytes URL-encoded), rounded up to leave a margin. A save sends
 * every changed card in one body, so this is the most a card can hold, not a promise that a save fits: other unsaved
 * cards count toward the same body, and a save that is too large altogether is stopped by the save bar, which says so.
 */
const MAX_TEXT_FIELD_BYTES = MAX_SAVE_BYTES - 512;

/**
 * Why `text` cannot be a card's words, or null when it can. It is measured as the save sends it (`sentText`: line ends
 * become `\n`), URL-encoded as drafts.ts `saveBytes` counts it; that cheap check comes first.
 */
export function cardTextRefusal(text: string): string | null {
  const sent = sentText(text);
  if (sent.trim() === "") return "A card needs some text. To remove it, delete the card.";
  if (new URLSearchParams({ text: sent }).toString().length - "text=".length > MAX_TEXT_FIELD_BYTES) {
    return "This is too large to save in one card, even as the only change. Shorten it, or split it across cards.";
  }
  if (graphemeCount(sent) > MAX_TEXT_GRAPHEMES) {
    return `This is longer than a card holds: ${MAX_TEXT_GRAPHEMES.toLocaleString("en")} characters at most.`;
  }
  return null;
}
