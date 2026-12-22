// Who the editor has shown as reading each card since its unsaved words began, and which cards a save left unwritten
// because more people would read them now. A save names the first, so words never reach more people than the member was
// shown. See "Who a save is for" in docs/site/profile-editor.md.
import { cardVisibility, narrows, type Visibility } from "@unset-sh/authz/visibility";
import { untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import type { Draft } from "./drafts.ts";
import { type Problem, reasonOf, widenedReason } from "./refusals.ts";

/** Who reads a card, and its page; the page's level is null when it could not be read, which counts as nobody. */
type Readers = { readonly card: Visibility; readonly page: Visibility | null };

export class CardReaders {
  #pageLevel: () => Visibility | null;
  /** The fewest people shown for each card with unsaved changes since those began, by draft id. */
  #since = new SvelteMap<string, Readers>();
  /** The cards refused as wider, whose warning stands until the member saves them all the same or nobody more reads them. */
  #refused = new SvelteSet<string>();

  constructor(pageLevel: () => Visibility | null) {
    this.#pageLevel = pageLevel;
  }

  #now(draft: Draft): Readers {
    const page = this.#pageLevel();
    return { card: cardVisibility(page ?? "only-me", draft.visibility ?? undefined), page };
  }

  /** Whether more people would read the card now than were shown for its unsaved words. */
  #wider(draft: Draft): boolean {
    const since = this.#since.get(draft.id);
    return since !== undefined && narrows(this.#now(draft).card, since.card);
  }

  /** Notes who is shown for `draft` now: only fewer people count while it is `unsaved`, and once it is not, it starts anew. */
  note(draft: Draft, unsaved: boolean) {
    const now = this.#now(draft);
    untrack(() => {
      const since = this.#since.get(draft.id);
      if (!unsaved) {
        this.#since.delete(draft.id);
        this.#refused.delete(draft.id);
      } else if (since === undefined || (now.page !== null && narrows(since.card, now.card))) {
        this.#since.set(draft.id, now);
      }
    });
  }

  /** Whom a save of `draft` names: those shown for its words or, `accepting` its warning, those the warning names. */
  named(draft: Draft, accepting: boolean): Visibility {
    if (accepting && this.#refused.has(draft.id) && this.#wider(draft)) return this.#now(draft).card;
    return this.#since.get(draft.id)?.card ?? this.#now(draft).card;
  }

  /** The member pressed Save with these cards' warnings on the screen. */
  accept(drafts: readonly Draft[]) {
    for (const draft of drafts.filter(({ id }) => this.#refused.has(id))) {
      if (this.#wider(draft)) this.#since.set(draft.id, this.#now(draft));
      this.#refused.delete(draft.id);
    }
  }

  /** A save did not write the card of draft `id`: more people would read it. */
  refuse(id: string) {
    this.#refused.add(id);
  }

  /** The page was read: a warning goes when nobody more would read its card after all. */
  settle(drafts: readonly Draft[]) {
    for (const draft of drafts) if (!this.#wider(draft)) this.#refused.delete(draft.id);
  }

  /** What to tell the member of a card refused as wider. It is about the card's readers, so no edit takes it away. */
  warningOf(draft: Draft): Problem | undefined {
    if (draft.deleted || !this.#refused.has(draft.id)) return undefined;
    if (!this.#wider(draft)) return { reason: reasonOf("audience_widened", true) };
    const now = this.#now(draft);
    const page = this.#since.get(draft.id)?.page ?? null;
    return { reason: widenedReason(now.card, page !== null && now.page !== null && narrows(now.page, page)) };
  }
}
