// The rows a card's menus offer: one list for the right-click menu and the More button.
import { describe, expect, test } from "vitest";
import { CARD_TYPES, UNKNOWN_KIND } from "@unset-sh/card-grid";
import type { WordsActions } from "#lib/components/markdown-editor/words-actions.ts";
import {
  type CardActions,
  cardContribution,
  cardGroups,
  itemGroups,
  menuGroups,
  LINKS_SHOW_OPTIONS,
  showChoices,
  sizesOf,
} from "./card-actions.ts";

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
  onmarkdown: () => undefined,
  onnote: () => undefined,
  cell: "card-1",
  closeFocus: () => null,
  ...change,
});
/** A card with no words: no Markdown rows. */
const wordless = (change: Partial<CardActions>): CardActions => {
  const { onmarkdown: _onmarkdown, ...rest } = card(change);
  return rest;
};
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
    expect(sizesOf(CARD_TYPES.text).sizes).toHaveLength(16);
  });
});

describe("cardGroups", () => {
  test("the Markdown rows, then Move, Size and Style as submenus, then Delete", () => {
    const groups = cardGroups(card());
    expect(groups.map((group) => [group.heading, group.submenu])).toEqual([
      [undefined, undefined],
      ["Move", true],
      ["Size", true],
      ["Style", true],
      [undefined, undefined],
    ]);
    expect(groups[0]?.actions.map((a) => a.label)).toEqual(["Edit as Markdown…", "Import Markdown file…"]);
    expect(groups[1]?.actions.map((a) => [a.label, a.shortcut])).toEqual([
      ["Move left", "Alt ←"],
      ["Move right", "Alt →"],
      ["Move earlier", "Alt ↑"],
      ["Move later", "Alt ↓"],
    ]);
    expect(groups[4]?.actions.map((a) => [a.label, a.shortcut, a.destructive])).toEqual([["Delete card", "Del", true]]);
  });

  test("a card with no words has no Markdown rows; one of a kind this version does not know has no styles", () => {
    const skills = cardGroups(wordless({ rules: CARD_TYPES.skills, size: { w: 2, h: 1 } }));
    expect(skills.map((group) => group.heading)).toEqual(["Move", "Size", "Style", undefined]);
    const unknown = cardGroups(wordless({ rules: UNKNOWN_KIND, size: { w: 1, h: 1 } }));
    expect(unknown.map((group) => group.heading)).toEqual(["Move", "Size", undefined]);
    expect(unknown[0]?.actions.map((a) => a.label)).toEqual(["Move left", "Move right", "Move earlier", "Move later"]);
    expect(unknown[1]?.actions).toHaveLength(20);
    expect(unknown[2]?.actions.map((a) => a.label)).toEqual(["Delete card"]);
  });

  test("a tablet or a phone moves a card only earlier and later", () => {
    expect(labels(card({ across: false }))[1]).toEqual(["Move earlier", "Move later"]);
  });

  test("the size grid names each size in words and checks the current one", () => {
    const grid = cardGroups(card({ size: { w: 3, h: 2 } }))[2];
    expect(grid?.columns).toBe(4);
    const checked = grid?.actions.filter((a) => a.checked);
    expect(checked?.map((a) => [a.label, a.ariaLabel])).toEqual([["3×2", "3 wide, 2 tall"]]);
  });

  test("a card that fills its frame offers only outlined and plain, and shows a stored filled as outlined", () => {
    const style = cardGroups(card({ rules: CARD_TYPES.pictures }))[3];
    expect(style?.actions.map((a) => [a.label, a.checked])).toEqual([
      ["Outlined", true],
      ["Plain", false],
    ]);
  });
});

describe("a card's items", () => {
  test("a links card's menu adds a link inline first and offers its display as a submenu next to Style", () => {
    const shown: string[] = [];
    let added = 0;
    const groups = cardGroups(
      wordless({
        rules: CARD_TYPES.links,
        items: {
          add: { label: "Add link", canAdd: true, onadd: () => (added += 1) },
          show: showChoices(LINKS_SHOW_OPTIONS, "list", (value) => shown.push(value)),
        },
      }),
    );
    expect(groups.map((group) => [group.heading, group.submenu ?? false])).toEqual([
      [undefined, false],
      ["Move", true],
      ["Size", true],
      ["Show", true],
      ["Style", true],
      [undefined, false],
    ]);
    expect(groups[0]?.actions.map((a) => a.label)).toEqual(["Add link"]);
    void groups[0]?.actions[0]?.onSelect();
    expect(added).toBe(1);
    const show = groups[3]?.actions ?? [];
    expect(show.map((a) => [a.label, a.checked])).toEqual([
      ["List", true],
      ["Icons", false],
    ]);
    for (const action of show) void action.onSelect();
    expect(shown).toEqual(["icons"]);
  });

  test("a code card's menu opens its form first", () => {
    let opened = 0;
    const groups = cardGroups(
      wordless({ rules: CARD_TYPES.code, edit: { label: "Edit code…", onedit: () => opened++ } }),
    );
    expect(groups[0]?.actions.map((a) => a.label)).toEqual(["Edit code…"]);
    void groups[0]?.actions[0]?.onSelect();
    expect(opened).toBe(1);
    expect(groups[1]?.heading).toBe("Move");
  });

  test("a card with no add row offers its display alone", () => {
    const groups = cardGroups(
      wordless({ rules: CARD_TYPES.pictures, items: { show: showChoices([["one", "One"]], "one", () => undefined) } }),
    );
    expect(groups[0]?.heading).toBe("Move");
    expect(groups.map((group) => group.heading)).toContain("Show");
  });

  test("the add row stays, disabled, once the card is full", () => {
    const groups = cardGroups(
      wordless({
        rules: CARD_TYPES.links,
        items: { add: { label: "Add link", canAdd: false, onadd: () => undefined } },
      }),
    );
    expect(groups[0]?.actions[0]?.disabled).toBe(true);
    expect(groups.map((group) => group.heading)).toEqual([undefined, "Move", "Size", "Style", undefined]);
  });

  test("an item's rows edit, move and remove that item alone", () => {
    const done: string[] = [];
    const rows = (index: number, count: number) =>
      itemGroups({
        name: "link",
        index,
        count,
        onedit: () => done.push("edit"),
        onmove: (to) => done.push(`move ${to}`),
        onremove: () => done.push("remove"),
      })[0]?.actions ?? [];
    expect(rows(0, 3).map((a) => [a.label, a.disabled ?? false])).toEqual([
      ["Edit link…", false],
      ["Move link up", true],
      ["Move link down", false],
      ["Remove link", false],
    ]);
    expect(rows(2, 3).map((a) => a.disabled ?? false)).toEqual([false, false, true, false]);
    for (const action of rows(1, 3)) void action.onSelect();
    expect(done).toEqual(["edit", "move 0", "move 2", "remove"]);
    // Inline, ahead of the card's rows: no heading, no submenu.
    const [group] = itemGroups({
      name: "link",
      index: 0,
      count: 1,
      onedit: () => {},
      onmove: () => {},
      onremove: () => {},
    });
    expect(group?.heading).toBeUndefined();
    expect(group?.submenu).toBeUndefined();
  });
});

describe("cardContribution", () => {
  test("links never leave the editor, and focus goes back to the cell unless a row named another control", () => {
    const contribution = cardContribution(card(), outside);
    expect(contribution.links).toBe(false);
    expect(contribution.closeFocus?.()).toBe("card-1");
    expect(cardContribution(card({ closeFocus: () => "add-card" }), outside).closeFocus?.()).toBe("add-card");
  });

  test("the Markdown rows open the dialog from the words or from a file", () => {
    const opened: string[] = [];
    const [markdown] = cardGroups(card({ onmarkdown: (from) => void opened.push(from) }));
    for (const action of markdown?.actions ?? []) void action.onSelect();
    expect(opened).toEqual(["words", "file"]);
  });

  test("inside the words, their rows come first, then the Markdown rows, adding a line, and the block types fold into a Turn into submenu", () => {
    const added: string[] = [];
    const words = {
      hasSelection: () => false,
      selectAll: () => undefined,
      block: () => undefined,
      addLine: (side: string) => void added.push(side),
      canMoveLine: (direction: number) => direction > 0,
      moveLine: (direction: number) => void added.push(direction > 0 ? "down" : "up"),
    } as unknown as WordsActions;
    const inside = { closest: () => ({}) } as unknown as Element;
    const [edit, markdown, line, turnInto, moves] = cardContribution(card({ words }), inside).groups;
    expect(edit?.actions.map((a) => a.label)).toEqual(["Cut", "Copy", "Paste", "Select all"]);
    expect(markdown?.actions.map((a) => a.label)).toEqual(["Edit as Markdown…", "Import Markdown file…"]);
    expect(line?.actions.map((a) => a.label)).toEqual([
      "Add line above",
      "Add line below",
      "Move line up",
      "Move line down",
    ]);
    expect(line?.actions.map((a) => a.disabled ?? false)).toEqual([false, false, true, false]);
    for (const action of line?.actions ?? []) void action.onSelect();
    expect(added).toEqual(["above", "below", "up", "down"]);
    expect(turnInto).toMatchObject({ heading: "Turn into", submenu: true });
    expect(moves).toMatchObject({ heading: "Move", submenu: true });
    expect(moves?.actions[0]?.label).toBe("Move left");
  });
});

describe("who sees a card", () => {
  const privacy = (group: ReturnType<typeof cardGroups>[number] | undefined) =>
    group?.actions.map(({ label, checked, disabled }) => ({ label, checked, disabled }));

  test("a saved card offers the five audiences before Delete, its own checked, and a choice calls back once", () => {
    const chosen: unknown[] = [];
    const groups = cardGroups(
      card({ privacy: { level: "friends", page: "public", disabled: false, onprivacy: (l) => chosen.push(l) } }),
    );
    const group = groups.find((each) => each.heading === "Who sees this · Your page is everyone");
    expect(privacy(group)).toEqual([
      { label: "Same as page", checked: false, disabled: false },
      { label: "Everyone", checked: false, disabled: false },
      { label: "Followers", checked: false, disabled: false },
      { label: "Friends", checked: true, disabled: false },
      { label: "Close friends", checked: false, disabled: false },
      { label: "Only me", checked: false, disabled: false },
    ]);
    void group?.actions[5]?.onSelect();
    void group?.actions[3]?.onSelect();
    expect(chosen).toEqual(["only-me"]);
    expect(groups.at(-1)?.actions[0]?.label).toBe("Delete card");
  });

  test("on a page for followers, friends and close friends are allowed but public is disabled", () => {
    const groups = cardGroups(
      card({ privacy: { level: null, page: "followers", disabled: false, onprivacy: () => 0 } }),
    );
    const group = groups.find((each) => each.heading === "Who sees this · Your page is followers");
    expect(group?.actions.filter((a) => !a.disabled).map((a) => a.label)).toEqual([
      "Same as page",
      "Followers",
      "Friends",
      "Close friends",
      "Only me",
    ]);
  });

  test.each([
    ["friends", ["Same as page", "Friends", "Close friends", "Only me"]],
    ["chosen", ["Same as page", "Close friends", "Only me"]],
    ["only-me", ["Same as page", "Only me"]],
    ["owner-only", ["Same as page", "Only me"]],
    ["signed-in", ["Same as page", "Followers", "Friends", "Close friends", "Only me"]],
    ["unknown-audience", ["Same as page", "Only me"]],
  ])("%s pages offer only equally or more restricted card audiences", (page, expected) => {
    const groups = cardGroups(card({ privacy: { level: null, page, disabled: false, onprivacy: () => undefined } }));
    const group = groups.find((each) => each.heading?.startsWith("Who sees this ·"));
    expect(group?.actions.filter((action) => !action.disabled).map((action) => action.label)).toEqual(expected);
  });

  test("on a page whose audience could not be read, a card can only follow it or be closed", () => {
    const groups = cardGroups(
      card({ privacy: { level: null, page: null, disabled: false, onprivacy: () => undefined } }),
    );
    const group = groups.find((each) => each.heading === "Who sees this · Your page's audience could not be read");
    expect(group?.actions.filter((action) => !action.disabled).map((action) => action.label)).toEqual([
      "Same as page",
      "Only me",
    ]);
  });

  test("a card with unsaved changes says to save first, and a new card has no row", () => {
    const groups = cardGroups(
      card({ privacy: { level: null, page: "public", disabled: true, onprivacy: () => undefined } }),
    );
    expect(groups.find((each) => each.heading === "Who sees this (save first)")?.actions.every((a) => a.disabled)).toBe(
      true,
    );
    expect(cardGroups(card()).some((each) => each.heading?.startsWith("Who sees this"))).toBe(false);
  });
});

describe("menuGroups", () => {
  test("a text card's More menu offers line moves first, for phones that cannot drag a block", () => {
    const moved: number[] = [];
    const words = { moveLine: (direction: number) => void moved.push(direction) } as unknown as WordsActions;
    const [line, ...rest] = menuGroups(card({ words }));
    expect(line?.heading).toBe("Line");
    expect(line?.actions.map((a) => a.label)).toEqual(["Move line up", "Move line down"]);
    for (const action of line?.actions ?? []) void action.onSelect();
    expect(moved).toEqual([-1, 1]);
    const labels = (groups: ReturnType<typeof cardGroups>) => groups.map((g) => g.actions.map((a) => a.label));
    expect(labels(rest)).toEqual(labels(cardGroups(card({ words }))));
    expect(labels(menuGroups(card({ words: null })))).toEqual(labels(cardGroups(card({ words: null }))));
  });
});

describe("a card's sensitive pictures", () => {
  test("a card with labels offers each as a checkbox row in a submenu, and toggling one changes only it", () => {
    const chosen: (readonly string[])[] = [];
    const group = cardGroups(
      card({ rules: CARD_TYPES.pictures, labels: { chosen: ["porn"], onlabels: (next) => chosen.push(next) } }),
    ).find((each) => each.heading === "Sensitive pictures");
    expect(group?.submenu).toBe(true);
    expect(group?.actions.map(({ label, on }) => [label, on])).toEqual([
      ["Nudity", false],
      ["Sexual content", false],
      ["Porn", true],
      ["Graphic violence or gore", false],
    ]);
    void group?.actions[0]?.onSelect();
    void group?.actions[2]?.onSelect();
    expect(chosen).toEqual([["porn", "nudity"], []]);
  });

  test("a card without pictures has no such row", () => {
    expect(cardGroups(card()).some((each) => each.heading === "Sensitive pictures")).toBe(false);
  });
});
