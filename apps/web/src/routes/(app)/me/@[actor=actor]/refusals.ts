// Why a save did not write a card, in words for the member. The answer names each card by its place in the request and
// a code (apps/api/src/domains/profile/own-documents.ts: `conflicts`, `refused` and RefusalCode), so this reads the codes
// and says what to do next. A message about a card's words says they are still on the page.
import type { Sent } from "./drafts.ts";

/** The part of a save's answer this file reads. */
export type SaveAnswer = {
  readonly conflicts: readonly { readonly index: number }[];
  readonly refused: readonly { readonly index: number; readonly code: string; readonly field?: string }[];
};

/**
 * A card the save did not write: what to tell the member, and the words it sent when it sent words. A card whose
 * content went has that content as JSON instead, and the field inside it the API refused, when it named one
 * ("items/3/uri"). A card that was only moved, restyled or deleted has none.
 */
export type Problem = {
  readonly reason: string;
  readonly text?: string;
  readonly content?: string;
  readonly field?: string;
};

const CONFLICT_WORDS =
  "This card changed somewhere else since you opened it. Copy your words, reload the page, then add them to the new version.";
const CONFLICT = "This card changed somewhere else since you opened it. Reload the page, then make your change again.";

const REASONS: Readonly<Record<string, string>> = {
  document_empty: "An empty card isn't saved. Write something in it, or delete it.",
  document_invalid: "This card holds something that can't be saved. Remove the last thing you added, then save again.",
  // A content entry's refusals (apps/api src/domains/profile/save-content.ts SaveContentCode).
  kind_mismatch: "This card changed somewhere else since you opened it. Reload the page, then make your change again.",
  uri_scheme: "An address here doesn't start with https:// or http://. Change it, then save again.",
  email_invalid: "An email address here isn't one plain address, like name@example.com. Change it, then save again.",
  text_too_long: "Something in this card is too long. Shorten it, then save again.",
  list_too_long: "This card has too many items. Remove one, then save again.",
  content_invalid: "Something in this card can't be saved. Change what you last edited in it, then save again.",
  image_address: "A picture in this card isn't one from your library. Remove it, or pick one from your library.",
  image_repeat: "A picture is used more than once in this card. Remove the repeat, then save again.",
  image_new: "A picture here isn't one this card already had. Remove it, then save again.",
  // A draft lasts a day from its upload (apps/api src/adapters/valkey/image-drafts.ts, `EX` one day); publishing it
  // does not remove it, so only one past its day has gone.
  image_draft_missing:
    "A picture you added here has expired: pictures not saved within a day are dropped. Remove it, add it again, then save.",
  page_full: "Your page is full. Delete a card to make room, then save again.",
  surface_invalid: "This card doesn't come in that style. Pick another style from its menu, then save again.",
  layout_invalid: "This card can't be that size. Pick another size from its menu, then save again.",
};

const OTHER_WORDS = "This card couldn't be saved. Copy your words, reload the page and try again.";
const OTHER = "This card couldn't be saved. Reload the page and try again.";

/** What to tell the member about a refusal `code`; `words` when the card sent words, which they may want to keep. */
export const reasonOf = (code: string, words: boolean): string => REASONS[code] ?? (words ? OTHER_WORDS : OTHER);

const PLACES: Readonly<Record<string, string>> = { items: "Item", buttons: "Button", images: "Picture" };
const PARTS: Readonly<Record<string, string>> = { uri: "address", address: "email address", alt: "description" };

/** Where in a card a refused `field` is ("items/3/uri" is "Item 4, address"), or undefined when it names the card itself. */
export function placeOf(field: string | undefined): string | undefined {
  const found = field === undefined ? null : /^(items|buttons|images)\/([0-9]+)(?:\/([a-z]+))?/.exec(field);
  if (found === null) return field === undefined ? undefined : (PARTS[field] ?? field);
  const [, group = "", index = "0", part] = found;
  const place = `${PLACES[group] ?? group} ${Number(index) + 1}`;
  return part === undefined ? place : `${place}, ${PARTS[part] ?? part}`;
}

/**
 * The cards a save left unwritten, by draft id. `sent` is what the save sent, in request order, so an answer's index
 * names the card at that place, whatever the entry did: an edit, a restyle, a place or a delete.
 */
export function problemsOf(save: SaveAnswer, sent: ReadonlyMap<string, Sent>): Map<string, Problem> {
  const entries = [...sent.values()];
  const problems = new Map<string, Problem>();
  const note = (index: number, reason: (words: boolean) => string, field?: string) => {
    const entry = entries[index];
    if (entry === undefined || problems.has(entry.id)) return;
    if ("text" in entry) problems.set(entry.id, { reason: reason(true), text: entry.text });
    else if ("content" in entry) {
      const content = JSON.stringify(entry.content);
      problems.set(
        entry.id,
        field === undefined ? { reason: reason(false), content } : { reason: reason(false), content, field },
      );
    } else problems.set(entry.id, { reason: reason(false) });
  };
  for (const { index } of save.conflicts) note(index, (words) => (words ? CONFLICT_WORDS : CONFLICT));
  for (const { index, code, field } of save.refused) note(index, (words) => reasonOf(code, words), field);
  return problems;
}
