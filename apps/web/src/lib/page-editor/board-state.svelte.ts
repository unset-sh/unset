// The cards as the member edits them, and what changes them: moves, resizes, deletes, Undo and announcements.
import { flushSync, tick, untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { CardSize } from "@unset-sh/card-grid";
import type { OwnedCard } from "#lib/card-board/cards.ts";
import { type PicturesLeft, picturesLeft } from "./pictures-public.ts";
import type { ItemContent } from "#lib/card-board/content.ts";
import { wantsLessMotion } from "#lib/less-motion.ts";
import type { Move } from "#lib/card-board/layout.ts";
import type { Visibility } from "@unset-sh/authz/visibility";
import type { WordsActions } from "#lib/components/markdown-body/index.ts";
import { cardName, type KIND_ORDER } from "#lib/components/cards/registry.ts";
import { CardReaders } from "./card-readers.svelte.ts";
import {
  addedDraft,
  cleared,
  type Draft,
  draftsAfterDelete,
  draftsAfterMove,
  draftsAfterResize,
  draftsAfterSize,
  emptyPictures,
  openedDrafts,
  shown,
} from "./drafts.ts";
import type { Press } from "./press.ts";
import { type Problem, placeOf } from "./refusals.ts";

const whereOf = (problem: Problem) => {
  const place = placeOf(problem.field);
  return place === undefined ? "" : ` (${place})`;
};

/** The kinds of card the add dialog lists, in the registry's order. */
export type Kind = (typeof KIND_ORDER)[number];

/** A card's name, by its kind and its place in the page's reading order: "Text card 2". */
export const nameAt = (draft: Draft, index: number) =>
  draft.card.kind === "unknown" ? `Card ${index + 1}` : `${cardName(draft.card.kind)} ${index + 1}`;

export const cellId = (draft: Draft) => `card-${draft.id}`;

const MOVED: Record<Move, string> = {
  left: "moved left",
  right: "moved right",
  up: "moved up",
  down: "moved down",
  earlier: "moved earlier",
  later: "moved later",
  wider: "made wider",
  narrower: "made narrower",
};

export class BoardState {
  /** Plain counter for the ids of cards not saved yet; never read by the template. */
  #nextDraft = 0;

  /** The cards as the member edits them; they outlive a reload of the page's data. */
  documents = $state<Draft[]>([]);
  /** The cards the last save left unwritten and why, by draft id; shown while the card still holds what was sent. */
  problems = $state.raw<ReadonlyMap<string, Problem>>(new SvelteMap());
  /** Whom each card's unsaved words are for, and the warnings when a save would show them to more people. */
  readonly readers: CardReaders;
  /** What each card's editor offers its right-click menu, by draft id; an entry is null until that editor exists. */
  words = $state<Record<string, WordsActions | null | undefined>>({});
  /** The card the member is working on: brand draws its ring and the pointer's handles. Null when none is. */
  selected = $state<string | null>(null);
  /** What the last card action did, read out by assistive technology. */
  announcement = $state("");
  /** The last answer that said of pictures left public, and the cards the page had then. */
  #told = $state.raw<{ readonly answer: PicturesLeft; readonly cards: readonly OwnedCard[] } | null>(null);
  /**
   * The last delete or move, which the save bar's Undo brings back: its name, the drafts before and after, and the id
   * that takes focus. It has no time limit (WCAG 2.2 SC 2.2.1) and ends with the next change to the drafts.
   */
  undoable = $state.raw<{ what: string; before: Draft[]; after: string; focus: string } | null>(null);
  // Typing and item edits end Undo themselves, so this whole-board compare only runs for the rarer changes.
  canUndo = $derived(this.undoable !== null && JSON.stringify(this.documents) === this.undoable.after);

  /** The element the last Undo hands focus to, a new object each time: a display that turns shows it first. */
  restored = $state.raw<{ readonly id: string } | null>(null);

  /** The cards on the grid, in reading order. */
  placed = $derived(shown(this.documents));
  /** What the save bar says of each card the last save left unwritten; a deleted card is named by its kind. */
  unwritten = $derived([
    ...this.placed.flatMap(({ item, index }) =>
      emptyPictures(item)
        ? [`${nameAt(item, index)} has no pictures, so it isn't saved. Add a picture or delete it.`]
        : [],
    ),
    ...this.placed.flatMap(({ item, index }) => {
      const problem = this.problemOf(item);
      return problem === undefined
        ? []
        : [`${nameAt(item, index)} couldn't be saved${whereOf(problem)}: ${problem.reason}`];
    }),
    ...this.documents.flatMap((draft) => {
      const problem = draft.deleted ? this.problemOf(draft) : undefined;
      return problem === undefined
        ? []
        : [`${cardName(draft.card.kind)}, deleted, couldn't be saved${whereOf(problem)}: ${problem.reason}`];
    }),
  ]);

  /** The control a card's menu hands focus to when it closes, by id; null leaves it to the menu. */
  #focusAfterMenu: string | null = null;

  #press: Press;
  #cards: () => readonly OwnedCard[];

  constructor(cards: () => readonly OwnedCard[], pageLevel: () => Visibility | null, press: Press) {
    this.#press = press;
    this.#cards = cards;
    this.readers = new CardReaders(pageLevel);
    this.documents = untrack(() => this.opened(cards()));
  }

  added = (drafts: readonly Draft[], kind: Kind = "text"): Draft =>
    addedDraft(drafts, `draft-${this.#nextDraft++}`, kind);

  opened = (cards: readonly OwnedCard[]): Draft[] => (cards.length > 0 ? openedDrafts(cards) : [this.added([])]);

  problemOf = (draft: Draft): Problem | undefined => {
    const warning = this.readers.warningOf(draft);
    if (warning !== undefined) return warning;
    const found = this.problems.get(draft.id);
    if (found === undefined || (found.text !== undefined && found.text !== draft.text)) return undefined;
    return found.content === undefined || found.content === JSON.stringify(draft.content) ? found : undefined;
  };

  /**
   * Keeps what a change's answer said of pictures left public, should the page's next read fail: only one that succeeds,
   * and so brings the cards anew, says otherwise.
   */
  keepPicturesLeft = (answer: PicturesLeft) => {
    if (picturesLeft(answer) !== "") this.#told = { answer, cards: this.#cards() };
  };

  /** What to say of pictures left public: `page`, as it was last read, unless a later answer is kept. */
  picturesLeft(page: PicturesLeft): PicturesLeft {
    return this.#told !== null && this.#told.cards === this.#cards() ? this.#told.answer : page;
  }

  /** Says `message`, again when it repeats the last one: a live region reads a change, and the same text is none. */
  announce = async (message: string) => {
    this.announcement = "";
    await tick();
    this.announcement = message;
  };

  /** Hands `id` to the menu's close, which takes focus there once; `id` null leaves it to the menu. */
  setFocusAfterMenu = (id: string | null) => {
    this.#focusAfterMenu = id;
  };

  takeFocusAfterMenu = (): string | null => {
    const next = this.#focusAfterMenu;
    this.#focusAfterMenu = null;
    return next;
  };

  /**
   * Gives the card new content, and says so. `undo` offers the change back; `focus` takes focus once the menu closes.
   */
  changeContent = (draft: Draft, content: ItemContent, change: { message: string; undo?: string; focus?: string }) => {
    const before = change.undo === undefined ? null : $state.snapshot(this.documents);
    draft.content = content;
    this.undoable =
      before !== null && change.undo !== undefined
        ? { what: change.message, before, after: JSON.stringify(this.documents), focus: change.undo }
        : null;
    if (change.focus !== undefined) this.#focusAfterMenu = change.focus;
    void this.announce(`${change.message}. Not saved yet.`);
  };

  /**
   * Lays the board out again with `change`, in a view transition where motion is welcome; resolves once the page
   * shows it.
   */
  relayout = async (change: () => void): Promise<void> => {
    if (typeof document.startViewTransition !== "function" || wantsLessMotion()) {
      change();
      await tick();
    } else await document.startViewTransition(() => flushSync(change)).updateCallbackDone;
  };

  /** Where the card `id` is among `drafts`, as an announcement says it. */
  whereIs = (id: string, drafts: readonly Draft[]): string => {
    const at = shown(drafts).findIndex((each) => each.item.id === id);
    const place = drafts.find((each) => each.id === id)?.layout;
    const where = place ? `: column ${place.x + 1}, row ${place.y + 1}, ${place.w} wide, ${place.h} tall` : "";
    return `now card ${at + 1}${where}`;
  };

  /** Moves or widens the card, and says so; null when that changes nothing. */
  move = (draft: Draft, how: Move): Promise<void> | null => {
    const next = draftsAfterMove(this.documents, draft.id, how);
    if (next === null) return null;
    this.offerUndo("Card moved", next, draft);
    void this.announce(`Card ${MOVED[how]}, ${this.whereIs(draft.id, next)}. Not saved yet.`);
    return this.relayout(() => (this.documents = next));
  };

  /** Makes the card one row taller or shorter, and says so; null at its type's limit, as `move`. */
  resizeRows = (draft: Draft, taller: 1 | -1, name: string): Promise<void> | null => {
    const next = draftsAfterResize(this.documents, draft.id, "se", 0, taller);
    if (next === null) return null;
    this.offerUndo(`${name} resized`, next, draft);
    void this.announce(
      `${name} made ${taller > 0 ? "taller" : "shorter"}, ${this.whereIs(draft.id, next)}. Not saved yet.`,
    );
    return this.relayout(() => (this.documents = next));
  };

  /** Gives the card the size its menu chose, and says so, as `move`. */
  resize = (draft: Draft, size: CardSize, name: string): Promise<void> | null => {
    const next = draftsAfterSize(this.documents, draft.id, size);
    if (next === null) return null;
    this.offerUndo(`${name} resized`, next, draft);
    void this.announce(`${name} resized, ${this.whereIs(draft.id, next)}. Not saved yet.`);
    return this.relayout(() => (this.documents = next));
  };

  /** Offers Undo in the save bar for a board change that leaves `next`, back to the drafts as they stand now. */
  offerUndo = (what: string, next: Draft[], draft: Draft, before: Draft[] = $state.snapshot(this.documents)) => {
    this.undoable = { what, before, after: JSON.stringify(next), focus: cellId(draft) };
  };

  /** The cell after the card's on the screen, or the add tile: where focus goes once the card is deleted. */
  #nextFocus = (draft: Draft): string => {
    const cells = [...document.querySelectorAll("[data-board-cell]")].map((cell) => cell.id);
    return cells[cells.indexOf(cellId(draft)) + 1] ?? "add-card";
  };

  /** Deletes the card, offers Undo, and answers the id of the control that takes focus next. */
  remove = (draft: Draft): string => {
    const next = this.#nextFocus(draft);
    const before = $state.snapshot(this.documents);
    const result = draftsAfterDelete(before, draft.id);
    if (result === null) return cellId(draft);
    const what = `${cardName(draft.card.kind)} deleted`;
    this.undoable = { what, before, after: JSON.stringify(result), focus: cellId(draft) };
    this.selected = null;
    void this.announce(`${what}. Not saved yet.`);
    void this.relayout(() => (this.documents = result));
    return next;
  };

  /**
   * Once focus leaves a saved text card whose words were all cleared, takes it off the page as a delete would. Undo
   * brings it back with the words it was saved with. Focus often leaves on the press of a button the card's going would
   * move.
   */
  dropIfCleared = (draft: Draft) => this.#press.after(() => this.#dropIfCleared(draft));

  #dropIfCleared = (draft: Draft) => {
    if (!cleared(draft)) return;
    const now = $state.snapshot(this.documents);
    const result = draftsAfterDelete(now, draft.id);
    if (result === null) return;
    const before = now.map((each) => (each.id === draft.id ? { ...each, text: each.opened } : each));
    const what = "Empty text card removed";
    this.undoable = { what, before, after: JSON.stringify(result), focus: cellId(draft) };
    if (this.selected === draft.id) this.selected = null;
    void this.announce(`${what}. Not saved yet. Undo brings its words back.`);
    // Not in a view transition: it would cover the button for the click that ends the press.
    this.documents = result;
  };

  /**
   * Takes what a save or a reload read into the drafts. An Undo still on offer then goes back to `before` with the same
   * read taken in, so it undoes its own change and nothing of what was read.
   */
  reconcile = (take: (drafts: readonly Draft[]) => Draft[]) => {
    const kept = this.canUndo ? this.undoable : null;
    this.documents = take($state.snapshot(this.documents));
    this.undoable =
      kept === null ? null : { ...kept, before: take(kept.before), after: JSON.stringify(this.documents) };
  };

  /** Puts the drafts back as they stood before the change Undo is for, and focuses what came back. */
  undo = async () => {
    if (!this.canUndo || this.undoable === null) return;
    const { before, focus } = this.undoable;
    this.undoable = null;
    await this.relayout(() => {
      this.documents = before;
      this.restored = { id: focus };
    });
    const target = document.getElementById(focus);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
    void this.announce("Restored.");
  };
}
