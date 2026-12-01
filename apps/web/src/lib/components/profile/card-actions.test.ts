// The rows a card's menus offer: one list for the right-click menu and the More button.
import { describe, expect, test } from "vitest";
import { CARD_TYPES } from "#lib/card-board/card-types.ts";
import type { WordsActions } from "#lib/components/ui/markdown-editor/words-actions.ts";
import { type CardActions, cardContribution, cardGroups, sizesOf } from "./card-actions.ts";

const card = (change: Partial<CardActions> = {}): CardActions => ({
  rules: CARD_TYPES.text,
  size: { w: 2, h: 2 },
  surface: "filled",
  across: true,
  canMove: () => true,
  words: null,
  onmove: () => undefined,
  onsize: () => undefined,
  onsurface: () => undefined,
  ondelete: () => undefined,
  onnote: () => undefined,
  cell: "card-1",
  closeFocus: () => null,
  ...change,
});
const labels = (actions: CardActions) => cardGroups(actions).map((group) => group.actions.map((a) => a.label));
const outside = { closest: () => null } as unknown as Element;

describe("sizesOf", () => {
  test("one row per height, each in width order, as wide as the type's widths", () => {
    const { sizes, columns } = sizesOf(CARD_TYPES.contact);
    expect(columns).toBe(3);
    expect(sizes).toEqual([
      { w: 1, h: 1 },
      { w: 2, h: 1 },
      { w: 3, h: 1 },
    ]);
    expect(sizesOf(CARD_TYPES.text).columns).toBe(4);
    expect(sizesOf(CARD_TYPES.text).sizes).toHaveLength(12);
  });
});

describe("cardGroups", () => {
  test("moves, the size grid, the styles and Delete, in that order", () => {
    const groups = cardGroups(card());
    expect(groups.map((group) => group.heading)).toEqual([undefined, "Size · Shift + arrows", "Style", undefined]);
    expect(groups[0]?.actions.map((a) => [a.label, a.shortcut])).toEqual([
      ["Move left", "Alt ←"],
      ["Move right", "Alt →"],
      ["Move up", "Alt ↑"],
      ["Move down", "Alt ↓"],
    ]);
    expect(groups[3]?.actions.map((a) => [a.label, a.shortcut, a.destructive])).toEqual([["Delete card", "Del", true]]);
  });

  test("a tablet or a phone moves a card only up and down", () => {
    expect(labels(card({ across: false }))[0]).toEqual(["Move up", "Move down"]);
  });

  test("the size grid names each size in words and checks the current one", () => {
    const grid = cardGroups(card({ size: { w: 3, h: 2 } }))[1];
    expect(grid?.columns).toBe(4);
    const checked = grid?.actions.filter((a) => a.checked);
    expect(checked?.map((a) => [a.label, a.ariaLabel])).toEqual([["3×2", "3 wide, 2 tall"]]);
  });

  test("a card that fills its frame offers only outlined and plain, and shows a stored filled as outlined", () => {
    const style = cardGroups(card({ rules: CARD_TYPES.pictures }))[2];
    expect(style?.actions.map((a) => [a.label, a.checked])).toEqual([
      ["Outlined", true],
      ["Plain", false],
    ]);
  });
});

describe("cardContribution", () => {
  test("links never leave the editor, and focus goes back to the cell unless a row named another control", () => {
    const contribution = cardContribution(card(), outside);
    expect(contribution.links).toBe(false);
    expect(contribution.closeFocus?.()).toBe("card-1");
    expect(cardContribution(card({ closeFocus: () => "add-card" }), outside).closeFocus?.()).toBe("add-card");
  });

  test("inside the words, their rows come first and the block types fold into a Turn into submenu", () => {
    const words = {
      hasSelection: () => false,
      selectAll: () => undefined,
      block: () => undefined,
    } as unknown as WordsActions;
    const inside = { closest: () => ({}) } as unknown as Element;
    const [edit, turnInto, moves] = cardContribution(card({ words }), inside).groups;
    expect(edit?.actions.map((a) => a.label)).toEqual(["Cut", "Copy", "Paste", "Select all"]);
    expect(turnInto).toMatchObject({ heading: "Turn into", submenu: true });
    expect(moves?.heading).toBeUndefined();
    expect(moves?.actions[0]?.label).toBe("Move left");
  });
});
