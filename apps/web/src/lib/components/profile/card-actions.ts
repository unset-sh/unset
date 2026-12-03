// A card's actions on the editor's board, as rows for the site's right-click menu (#lib/shell/context-menu.ts) and for
// the card's More button (card-menu.svelte). Both menus read this one list, so a mouse, the keyboard and touch reach
// the same rows. The page decides what each row does.

import type { CardRules, CardSize } from "@unset-sh/card-grid";
import { COLUMNS, type Move } from "#lib/card-board/layout.ts";
import type { Surface } from "@unset-sh/card-grid";
import type { IconName } from "@unset-sh/ui/components/icon/index.js";
import { BLOCKS, type WordsActions } from "#lib/components/markdown-editor/words-actions.ts";
import type { ContextGroup, Contribution } from "#lib/shell/context-menu.ts";

/** How a links card can show its links, as its menu names them. */
export const LINKS_SHOW_OPTIONS = [
  ["list", "List"],
  ["icons", "Icons"],
] as const;

/** How a pictures card can show its pictures, as its menu names them. */
export const PICTURES_SHOW_OPTIONS = [
  ["one", "One picture"],
  ["carousel", "Carousel"],
  ["mosaic", "Mosaic"],
] as const;

/** How a projects card can show its projects, as its menu names them. */
export const PROJECTS_SHOW_OPTIONS = [
  ["full", "With descriptions"],
  ["titles", "Titles only"],
] as const;

/** One way a card can show what it holds, as its menu's Show submenu lists it. */
export type ShowChoice = { label: string; checked: boolean; onSelect: () => void };

/** The choices of `options` ([value, label]), `value` checked; choosing another calls `onshow` with it. */
export const showChoices = <V extends string>(
  options: readonly (readonly [V, string])[],
  value: V,
  onshow: (value: V) => void,
): ShowChoice[] =>
  options.map(([option, label]) => ({ label, checked: option === value, onSelect: () => onshow(option) }));

/** The items of a card that has them (links, contact buttons, skills, projects, pictures), as its menus see them. */
export type ItemsActions = {
  /** The add row, for a kind the editor can add an item to: its words ("Add link"), and whether there is room. */
  add?: { label: string; canAdd: boolean; onadd: () => void };
  /** How the card shows its items, which its menu offers as a choice (showChoices); absent for a kind with none. */
  show?: readonly ShowChoice[];
};

/** One card as its menu sees it, read when a menu opens. */
export type CardActions = {
  /** Its type's limits and surfaces (@unset-sh/card-grid). */
  rules: CardRules;
  /** Its size on the desktop board, which the size grid checks. */
  size: CardSize;
  surface: Surface;
  /**
   * Whether the board shows the desktop's five columns, where a card has a column. A tablet or a phone packs the
   * cards in order (#lib/card-board/packing.ts), where only up and down change anything.
   */
  across: boolean;
  /** Whether `move` changes the grid. */
  canMove: (move: Move) => boolean;
  /** What the editor inside the card can do to its words; null until it exists. */
  words: WordsActions | null;
  onmove: (move: Move) => void;
  onsize: (size: CardSize) => void;
  onsurface: (surface: Surface) => void;
  ondelete: () => void;
  /**
   * Opens a text card's words as Markdown, for review before they replace the card's; `file` picks a file to open
   * first. Absent for a card with no words, whose menus then have no Markdown rows.
   */
  onmarkdown?: (from: "words" | "file") => void;
  /** The card's items, for a card that has them. */
  items?: ItemsActions;
  /** Opens the one form for all a card holds (a code card's "Edit code…"), for a card that has one. */
  edit?: { label: string; onedit: () => void };
  /**
   * Who sees the card: its own level, or null to follow the page's. Absent for a card not saved yet. `disabled` while
   * the card has unsaved changes, since a change of level may move the saved card to another store.
   */
  privacy?: {
    /** A level the menu does not offer (an earlier one, such as signed-in) checks no choice. */
    level: string | null;
    /** The page's own level: a choice wider than it is shown but disabled. */
    page: string;
    disabled: boolean;
    onprivacy: (level: CardPrivacy | null) => void;
  };
  /** Says something to assistive technology, when the browser refuses a clipboard action. */
  onnote: (message: string) => void;
  /** The id of the card's cell, where focus goes back when a menu closes. */
  cell: string;
  /**
   * The id of the control a row that moved or removed the card hands focus to once the page has redrawn, or null when
   * no row has.
   */
  closeFocus: () => string | null;
};

const MOVES: readonly { move: Move; label: string; icon: IconName; shortcut: string; across?: true }[] = [
  { move: "left", label: "Move left", icon: "tabler:arrow-left", shortcut: "Alt ←", across: true },
  { move: "right", label: "Move right", icon: "tabler:arrow-right", shortcut: "Alt →", across: true },
  { move: "up", label: "Move up", icon: "tabler:arrow-up", shortcut: "Alt ↑" },
  { move: "down", label: "Move down", icon: "tabler:arrow-down", shortcut: "Alt ↓" },
];
/** A card's own level, as the editor offers it: the page's five audiences. */
export type CardPrivacy = "public" | "followers" | "friends" | "chosen" | "only-me";
/** What the menu and the page's announcements call each choice of who sees a card; null follows the page. */
export const PRIVACY_NAMES: readonly (readonly [CardPrivacy | null, string])[] = [
  [null, "Same as page"],
  ["public", "Everyone"],
  ["followers", "Followers"],
  ["friends", "Friends"],
  ["chosen", "People I choose"],
  ["only-me", "Only me"],
];

/** What a page level is called, the earlier ones included (`signed-in`, `owner-only`). */
export const levelName = (level: string): string =>
  level === "signed-in"
    ? "Signed-in members"
    : level === "owner-only"
      ? "Only me"
      : (PRIVACY_NAMES.find(([value]) => value === level)?.[1] ?? "Only me");

/**
 * Whether a card on a page at `page` can be for `level`: never more people than the page. A public page allows any;
 * a page for one audience allows that audience or only the member; another group would reach nobody.
 */
export const allowedOn = (page: string, level: CardPrivacy | null): boolean =>
  level === null || page === "public" || level === page || level === "only-me";

/** What the menu and the page's announcements call each surface. */
export const SURFACE_NAMES: Record<Surface, string> = { filled: "Filled", outlined: "Outlined", plain: "Plain" };

/**
 * Every size the type allows on the desktop, one row per height and each row in width order, as the size grid lays
 * them out; `columns` is how many widths a row has.
 */
export function sizesOf(rules: CardRules): { sizes: CardSize[]; columns: number } {
  const widest = Math.min(rules.max.w, COLUMNS);
  const sizes: CardSize[] = [];
  for (let h = rules.min.h; h <= rules.max.h; h += 1)
    for (let w = rules.min.w; w <= widest; w += 1) sizes.push({ w, h });
  return { sizes, columns: widest - rules.min.w + 1 };
}

/** The rows that rewrite the card's words as Markdown, in a dialog that shows them before they replace the card's. */
const markdownGroups = ({ onmarkdown }: CardActions): ContextGroup[] =>
  onmarkdown === undefined
    ? []
    : [
        {
          actions: [
            { label: "Edit as Markdown…", icon: "tabler:file-code", onSelect: () => onmarkdown("words") },
            { label: "Import Markdown file…", icon: "upload", onSelect: () => onmarkdown("file") },
          ],
        },
      ];

/** The row that opens a card's form, or adds an item to a card that has items, first in its menus. */
function addGroups({ items, edit }: CardActions): ContextGroup[] {
  if (edit !== undefined) return [{ actions: [{ label: edit.label, icon: "edit", onSelect: edit.onedit }] }];
  const add = items?.add;
  return add === undefined
    ? []
    : [{ actions: [{ label: add.label, icon: "add", disabled: !add.canAdd, onSelect: add.onadd }] }];
}

/**
 * The card's rows for its More button and a right-click outside its words: opening its form or adding an item, a text
 * card's words as Markdown, then its place.
 */
export const cardGroups = (card: CardActions): ContextGroup[] => [
  ...addGroups(card),
  ...markdownGroups(card),
  ...placeGroups(card),
];

/** One item of a card (a link, a contact button) as its right-click menu sees it. */
export type ItemActions = {
  /** What the item is: "link", "button". */
  name: string;
  index: number;
  count: number;
  onedit: () => void;
  /** Moves the item to `to` among the card's items. */
  onmove: (to: number) => void;
  onremove: () => void;
};

/**
 * An item's own rows, which a right-click on it puts ahead of its card's: open its form, move it among the card's
 * items, or remove it alone. A move past either end stays, disabled.
 */
export const itemGroups = ({ name, index, count, onedit, onmove, onremove }: ItemActions): ContextGroup[] => [
  {
    actions: [
      { label: `Edit ${name}…`, icon: "edit", onSelect: onedit },
      { label: `Move ${name} up`, icon: "tabler:arrow-up", disabled: index === 0, onSelect: () => onmove(index - 1) },
      {
        label: `Move ${name} down`,
        icon: "tabler:arrow-down",
        disabled: index >= count - 1,
        onSelect: () => onmove(index + 1),
      },
      { label: `Remove ${name}`, icon: "delete", destructive: true, onSelect: onremove },
    ],
  },
];

/**
 * The card's own rows, Move, Size and Style each folded into a submenu so the menu stays short:
 * moving it on the page's grid (left and right only on the desktop), its size as brand's grid of
 * the sizes its type allows, its surface among those its type offers (none for a card of a kind this version does not
 * know), how a links card shows its links, and Delete. A move that cannot work from here stays, disabled. A stored surface the type does not offer is drawn as its first offer, and checked as that.
 */
function placeGroups(card: CardActions): ContextGroup[] {
  const { sizes, columns } = sizesOf(card.rules);
  const offered = card.rules.surfaces;
  const drawn = offered.includes(card.surface) ? card.surface : offered[0];
  return [
    {
      heading: "Move",
      submenu: true,
      actions: MOVES.filter(({ across }) => !across || card.across).map(({ move, label, icon, shortcut }) => ({
        label,
        icon,
        shortcut,
        disabled: !card.canMove(move),
        onSelect: () => card.onmove(move),
      })),
    },
    {
      heading: "Size",
      submenu: true,
      columns,
      actions: sizes.map((size) => ({
        label: `${size.w}×${size.h}`,
        ariaLabel: `${size.w} wide, ${size.h} tall`,
        checked: size.w === card.size.w && size.h === card.size.h,
        onSelect: () => card.onsize(size),
      })),
    },
    ...(card.items?.show === undefined ? [] : [showGroup(card.items.show)]),
    ...(drawn === undefined
      ? []
      : [
          {
            heading: "Style",
            submenu: true,
            actions: offered.map((value) => ({
              label: SURFACE_NAMES[value],
              checked: value === drawn,
              onSelect: () => {
                if (value !== drawn) card.onsurface(value);
              },
            })),
          },
        ]),
    ...(card.privacy === undefined ? [] : [privacyGroup(card.privacy)]),
    {
      actions: [{ label: "Delete card", icon: "delete", shortcut: "Del", destructive: true, onSelect: card.ondelete }],
    },
  ];
}

/** Who sees the card, folded into a submenu; disabled, with the reason, while the card has unsaved changes. */
const privacyGroup = ({ level, page, disabled, onprivacy }: NonNullable<CardActions["privacy"]>): ContextGroup => ({
  heading: disabled ? "Who sees this (save first)" : `Who sees this · Your page is ${levelName(page).toLowerCase()}`,
  submenu: true,
  actions: PRIVACY_NAMES.map(([value, label]) => ({
    label,
    checked: value === level,
    disabled: disabled || !allowedOn(page, value),
    onSelect: () => {
      if (value !== level) onprivacy(value);
    },
  })),
});

/** How a card shows its items, as a choice among its displays, folded into a submenu next to Style. */
const showGroup = (choices: readonly ShowChoice[]): ContextGroup => ({
  heading: "Show",
  submenu: true,
  actions: choices.map(({ label, checked, onSelect }) => ({
    label,
    checked,
    onSelect: () => {
      if (!checked) onSelect();
    },
  })),
});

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
    ...markdownGroups(card),
    // Crepe's "+" beside a block, which the editor does not draw (markdown-editor.svelte).
    {
      actions: [
        { label: "Add line above", icon: "add", onSelect: () => live.addLine("above") },
        { label: "Add line below", icon: "add", onSelect: () => live.addLine("below") },
      ],
    },
    {
      heading: "Turn into",
      submenu: true,
      actions: BLOCKS.map(({ kind, label }) => ({ label, onSelect: () => live.block(kind) })),
    },
  ];
}

/**
 * What a right-click on the card, or Shift+F10 or the menu key on its cell, offers the shell. Inside the words the menu
 * opens with the words' own rows first: cut, copy, paste, select all, the Markdown rows, and a "Turn into" submenu of
 * block types. A page cannot offer spelling suggestions, so the menu's hint says Shift + right-click keeps the browser's
 * own. An item inside a card that registers its own provider (`contextActions`) puts its rows ahead of the card's, as
 * the shell reads the innermost provider first (itemGroups).
 */
export function cardContribution(card: CardActions, target: Element): Contribution {
  const words = target.closest('[contenteditable="true"]') === null ? null : card.words;
  return {
    groups: words === null ? cardGroups(card) : [...wordsGroups(words, card), ...placeGroups(card)],
    // Back to the cell, or to the words' caret when the menu opened from them (null: where focus was).
    closeFocus: () => card.closeFocus() ?? (words === null ? card.cell : null),
    hint: words === null ? undefined : "Shift + right-click for the browser's menu, with spelling suggestions.",
    // Links never leave the editor, so the menu offers no "Open in new tab" for them.
    links: false,
  };
}
