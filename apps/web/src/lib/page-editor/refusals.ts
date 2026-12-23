// Why a save did not write a card, in words for the member, read from the answer's `conflicts` and `refused` codes.
import type { Sent } from "./drafts.ts";

/** The part of a save's answer this file reads. */
export type SaveAnswer = {
  readonly conflicts: readonly { readonly index: number }[];
  readonly refused: readonly { readonly index: number; readonly code: string; readonly field?: string }[];
};

/** A card the save did not write: what to tell the member, and the words or content (as JSON) it sent, if any. */
export type Problem = {
  readonly reason: string;
  readonly text?: string;
  readonly content?: string;
  readonly field?: string;
};

const CONFLICT_WORDS =
  "This card changed somewhere else since you opened it. Copy your words, reload the page, then add them to the new version.";
const CONFLICT = "This card changed somewhere else since you opened it. Reload the page, then make your change again.";
/** For every conflict while the page itself is missing, deleted or never made: reloading does not help then. */
const PAGE_GONE =
  "Your page isn't there: open Settings › Privacy in another tab, choose who can see your page, then save here again.";

const REASONS: Readonly<Record<string, string>> = {
  document_empty: "An empty card isn't saved. Write something in it, or delete it.",
  document_invalid: "This card holds something that can't be saved. Remove the last thing you added, then save again.",
  // A content entry's refusals (SaveContentCode in the API's save-content.ts).
  kind_mismatch: "This card changed somewhere else since you opened it. Reload the page, then make your change again.",
  uri_scheme: "An address here doesn't start with https:// or http://. Change it, then save again.",
  email_invalid: "An email address here isn't one plain address, like name@example.com. Change it, then save again.",
  text_too_long: "Something in this card is too long. Shorten it, then save again.",
  list_too_long: "This card has too many items. Remove one, then save again.",
  content_invalid: "Something in this card can't be saved. Change what you last edited in it, then save again.",
  content_refused: "This card can't be saved as it is. Remove what you last added to it, then save again.",
  image_address: "A picture in this card isn't one from your library. Remove it, or pick one from your library.",
  image_repeat: "A picture is used more than once in this card. Remove the repeat, then save again.",
  image_new: "A picture here isn't one this card already had. Remove it, then save again.",
  // A draft lasts a day from its upload, and publishing it does not remove it, so only one past its day has gone.
  // A community's group host takes 1,000 pictures a day for each community, each under its size limit.
  image_limit:
    "This picture couldn't be stored: the community has added as many pictures as it can today, or the file is too large. Try again tomorrow, or remove it.",
  image_draft_missing:
    "A picture you added here has expired: pictures not saved within a day are dropped. Remove it, add it again, then save.",
  // The editor says who could read it (`widenedReason`) once it has read the page's level.
  audience_widened:
    "More people could read this card now than when you opened the page, so it wasn't saved. Copy your words, reload the page, then save again.",
  page_full: "Your page is full. Delete a card to make room, then save again.",
  surface_invalid: "This card doesn't come in that style. Pick another style from its menu, then save again.",
  layout_invalid: "This card can't be that size. Pick another size from its menu, then save again.",
};

const OTHER_WORDS = "This card couldn't be saved. Copy your words, reload the page and try again.";
const OTHER = "This card couldn't be saved. Reload the page and try again.";

/** What to tell the member about a refusal `code`; `words` when the card sent words, which they may want to keep. */
export const reasonOf = (code: string, words: boolean): string => REASONS[code] ?? (words ? OTHER_WORDS : OTHER);

const OPEN_TO: Readonly<Record<string, readonly [string, string]>> = {
  public: ["public", "anyone could read it"],
  "signed-in": ["open to everyone signed in", "they could read it"],
  followers: ["open to your followers", "they could read it"],
  friends: ["open to your friends", "they could read it"],
  chosen: ["open to your close friends", "they could read it"],
};

/**
 * Why a card was not saved that `level` lets more people read than the editor showed: the page was opened up since
 * (`byPage`), or the card itself.
 */
export function widenedReason(level: string, byPage: boolean): string {
  const [open, reader] = OPEN_TO[level] ?? [];
  if (open === undefined || reader === undefined) return reasonOf("audience_widened", true);
  const what = byPage ? `Your page is ${open} now` : `This card would be ${open} now`;
  return `${what}, so this wasn't saved: ${reader}. To save it all the same, press Save again.`;
}

const PLACES: Readonly<Record<string, string>> = { items: "Item", buttons: "Button", images: "Picture" };
const PARTS: Readonly<Record<string, string>> = { uri: "address", address: "email address", alt: "description" };

/**
 * Where in a card a refused `field` is ("items/3/uri" is "Item 4, address"), or undefined when it names the card
 * itself.
 */
export function placeOf(field: string | undefined): string | undefined {
  const found = field === undefined ? null : /^(items|buttons|images)\/([0-9]+)(?:\/([a-z]+))?/.exec(field);
  if (found === null) return field === undefined ? undefined : (PARTS[field] ?? field);
  const [, group = "", index = "0", part] = found;
  const place = `${PLACES[group] ?? group} ${Number(index) + 1}`;
  return part === undefined ? place : `${place}, ${PARTS[part] ?? part}`;
}

/**
 * The cards a save left unwritten, by draft id; an answer's index names the card at that place in `sent`. `pageGone`: the
 * member's page is missing.
 */
export function problemsOf(
  save: SaveAnswer,
  sent: ReadonlyMap<string, Sent>,
  pageGone: boolean = false,
): Map<string, Problem> {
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
  for (const { index } of save.conflicts)
    note(index, (words) => (pageGone ? PAGE_GONE : words ? CONFLICT_WORDS : CONFLICT));
  for (const { index, code, field } of save.refused) note(index, (words) => reasonOf(code, words), field);
  return problems;
}

/** What the save bar says of the cards a save should have deleted and did not; empty when there are none. */
export function undeletedText(undeleted: readonly { readonly again: boolean }[] = []): string {
  if (undeleted.length === 0) return "";
  return undeleted.every(({ again }) => again)
    ? "unset shows what you deleted to nobody else. Your account provider hasn't deleted it yet, so unset keeps trying."
    : "unset shows what you deleted to nobody else, but your account provider refused to delete it. Save to delete it again, or discard your changes to choose who sees it.";
}
