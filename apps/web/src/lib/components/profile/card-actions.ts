// A card's actions on the editor's board, as rows for the site's right-click menu (#lib/shell/context-menu.ts) and for
// the card's More button (card-menu.svelte). Both menus read this one list, so a mouse, the keyboard and touch reach
// the same rows. The page decides what each row does.

import type { Move } from "#lib/card-board/layout.ts";
import { type Surface, SURFACES } from "#lib/card-surface.ts";
import type { IconName } from "#lib/components/icon/index.js";
import { BLOCKS, type WordsActions } from "#lib/components/ui/markdown-editor/words-actions.ts";
import type { ContextGroup, Contribution } from "#lib/shell/context-menu.ts";

/** One card as its menu sees it, read when a menu opens. */
export type CardActions = {
  surface: Surface;
  /**
   * Whether the board shows the desktop's five columns, where a card has a column and a width. A tablet or a phone
   * packs the cards in order (#lib/card-board/packing.ts), where only up and down change anything.
   */
  across: boolean;
  /** Whether `move` changes the grid. */
  canMove: (move: Move) => boolean;
  /** What the editor inside the card can do to its words; null until it exists. */
  words: WordsActions | null;
  onmove: (move: Move) => void;
  onsurface: (surface: Surface) => void;
  ondelete: () => void;
  /** Says something to assistive technology, when the browser refuses a clipboard action. */
  onnote: (message: string) => void;
  /**
   * The id of the control focus goes to when a menu closes, or null for the menu's own choice. A row that moves or
   * removes the card names the control that holds focus next, once the page has redrawn.
   */
  closeFocus: () => string | null;
};

const MOVES: readonly { move: Move; label: string; icon: IconName; across?: true }[] = [
  { move: "left", label: "Move left", icon: "tabler:arrow-left", across: true },
  { move: "right", label: "Move right", icon: "tabler:arrow-right", across: true },
  { move: "up", label: "Move up", icon: "tabler:arrow-up" },
  { move: "down", label: "Move down", icon: "tabler:arrow-down" },
  { move: "wider", label: "Wider", icon: "tabler:maximize", across: true },
  { move: "narrower", label: "Narrower", icon: "tabler:minimize", across: true },
];
/** What the menu and the page's announcements call each surface. */
export const SURFACE_NAMES: Record<Surface, string> = { filled: "Filled", outlined: "Outlined", plain: "Plain" };

/** The card's own rows: moving it on the page's grid, its surface as a radio group, and Delete. */
export function cardGroups(card: CardActions): ContextGroup[] {
  return [
    {
      // A move that can never work at this width is left out; one that cannot work from here stays, disabled.
      actions: MOVES.filter(({ across }) => !across || card.across).map(({ move, label, icon }) => ({
        label,
        icon,
        disabled: !card.canMove(move),
        onSelect: () => card.onmove(move),
      })),
    },
    {
      heading: "Style",
      actions: SURFACES.map((value) => ({
        label: SURFACE_NAMES[value],
        checked: value === card.surface,
        onSelect: () => {
          if (value !== card.surface) card.onsurface(value);
        },
      })),
    },
    { actions: [{ label: "Delete", icon: "delete", destructive: true, onSelect: card.ondelete }] },
  ];
}

/** A clipboard row that, when the browser refuses, tells assistive technology what to do instead. */
const clipboard = (action: "cut" | "copy" | "paste", live: WordsActions, card: CardActions) => async () => {
  if (!(await live[action]())) card.onnote("The browser did not allow that. Use the keyboard shortcut instead.");
};

function wordsGroups(live: WordsActions, card: CardActions): ContextGroup[] {
  const selected = live.hasSelection();
  return [
    {
      actions: [
        { label: "Cut", disabled: !selected, onSelect: clipboard("cut", live, card) },
        { label: "Copy", disabled: !selected, onSelect: clipboard("copy", live, card) },
        { label: "Paste", onSelect: clipboard("paste", live, card) },
        { label: "Select all", onSelect: () => live.selectAll() },
      ],
    },
    {
      heading: "Turn into",
      actions: BLOCKS.map(({ kind, label }) => ({ label, onSelect: () => live.block(kind) })),
    },
  ];
}

/**
 * What a right-click on the card offers the shell. Inside the words the menu opens with the words' own rows first:
 * cut, copy, paste, select all, and the block types. A page cannot offer spelling suggestions, so the menu's hint says
 * Shift + right-click keeps the browser's own.
 */
export function cardContribution(card: CardActions, target: Element): Contribution {
  const words = target.closest('[contenteditable="true"]') === null ? null : card.words;
  return {
    groups: [...(words === null ? [] : wordsGroups(words, card)), ...cardGroups(card)],
    closeFocus: card.closeFocus,
    hint: words === null ? undefined : "Shift + right-click for the browser's menu, with spelling suggestions.",
  };
}
