// Why a save did not write a card, in words for the member. The answer names each card by its place in the request and
// a code (apps/api/src/domains/profile/own-documents.ts: `conflicts`, `refused` and RefusalCode), so this reads the codes
// and says what to do next. A message about a card's words says they are still on the page.
import type { Sent } from "./drafts.ts";

/** The part of a save's answer this file reads. */
export type SaveAnswer = {
  readonly conflicts: readonly { readonly index: number }[];
  readonly refused: readonly { readonly index: number; readonly code: string }[];
};

/**
 * A card the save did not write: what to tell the member, and the words it sent when it sent words. A card that was
 * only moved, restyled or deleted has none.
 */
export type Problem = { readonly reason: string; readonly text?: string };

const CONFLICT_WORDS =
  "This card changed somewhere else since you opened it. Copy your words, reload the page, then add them to the new version.";
const CONFLICT = "This card changed somewhere else since you opened it. Reload the page, then make your change again.";

const REASONS: Readonly<Record<string, string>> = {
  document_empty: "An empty card isn't saved. Write something in it, or delete it.",
  document_invalid: "This card holds something that can't be saved. Remove the last thing you added, then save again.",
  image_address: "A picture in this card isn't one from your library. Remove it, or pick one from your library.",
  image_repeat: "A picture is used more than once on your page. Keep it in one place.",
  page_full: "Your page is full. Delete a card to make room, then save again.",
  surface_invalid: "This card doesn't come in that style. Pick another style from its menu, then save again.",
};

const OTHER_WORDS = "This card couldn't be saved. Copy your words, reload the page and try again.";
const OTHER = "This card couldn't be saved. Reload the page and try again.";

/** What to tell the member about a refusal `code`; `words` when the card sent words, which they may want to keep. */
export const reasonOf = (code: string, words: boolean): string => REASONS[code] ?? (words ? OTHER_WORDS : OTHER);

/**
 * The cards a save left unwritten, by draft id. `sent` is what the save sent, in request order, so an answer's index
 * names the card at that place, whatever the entry did: an edit, a restyle, a place or a delete.
 */
export function problemsOf(save: SaveAnswer, sent: ReadonlyMap<string, Sent>): Map<string, Problem> {
  const entries = [...sent.values()];
  const problems = new Map<string, Problem>();
  const note = (index: number, reason: (words: boolean) => string) => {
    const entry = entries[index];
    if (entry === undefined || problems.has(entry.id)) return;
    problems.set(entry.id, "text" in entry ? { reason: reason(true), text: entry.text } : { reason: reason(false) });
  };
  for (const { index } of save.conflicts) note(index, (words) => (words ? CONFLICT_WORDS : CONFLICT));
  for (const { index, code } of save.refused) note(index, (words) => reasonOf(code, words));
  return problems;
}
