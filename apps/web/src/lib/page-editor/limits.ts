import { graphemeCount } from "#lib/profile-limits.ts";
import { sentText } from "./drafts.ts";

/** The largest save body this page accepts, in bytes. The gate (lib/server/http/routes.ts) and the save action both hold to it. */
export const MAX_SAVE_BYTES = 24_576;

/** The most characters a card's words may have: the lexicon limits `text` to 20,000 graphemes, as the API checks. */
export const MAX_TEXT_GRAPHEMES = 20_000;

/**
 * Room for one card's words in a save of only that card: the body less one entry's other fields (about 150 bytes
 * URL-encoded) and a margin. Other unsaved cards share the body, so this is a ceiling, not a promise a save fits.
 */
const MAX_TEXT_FIELD_BYTES = MAX_SAVE_BYTES - 512;

/**
 * Why `text` cannot be a card's words, or null when it can, measured as the save sends it (`sentText`, `saveBytes`).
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
