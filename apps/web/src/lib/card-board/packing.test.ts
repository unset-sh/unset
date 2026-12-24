import { describe, expect, test } from "vitest";
import { CARD_TYPES, type CardRules } from "@unset-sh/card-grid";
import { arrangeAlone } from "@unset-sh/card-grid/arrange";
import { arrange, type CardLayout, inDisplayOrder } from "./layout.ts";
import { type Columns, pack } from "./packing.ts";

type Card = { readonly name: string; readonly rules: CardRules; readonly layout: CardLayout };
const card = (name: string, rules: CardRules, x: number, y: number, w: number, h: number): Card => ({
  name,
  rules,
  layout: { x, y, w, h },
});
const { text, links, contact } = CARD_TYPES;

/** The cards packed on `columns`, as each one's name and place. */
function packed(cards: readonly Card[], columns: Columns) {
  const desktop = inDisplayOrder(
    arrange(
      cards,
      (each) => each.layout,
      (each) => each.rules,
    ),
  );
  return pack(desktop, columns, (each) => each.rules).map(({ item, place }) => [item.name, place] as const);
}

/** Whether no two places share a cell, and all fit `columns`. */
function apart(places: readonly CardLayout[], columns: number): boolean {
  const taken = new Set<string>();
  for (const { x, y, w, h } of places) {
    if (x < 0 || x + w > columns) return false;
    for (let row = y; row < y + h; row += 1)
      for (let column = x; column < x + w; column += 1) {
        if (taken.has(`${column},${row}`)) return false;
        taken.add(`${column},${row}`);
      }
  }
  return true;
}

const page = [
  card("intro", text, 0, 0, 3, 2),
  card("links", links, 3, 0, 1, 2),
  card("contact", contact, 4, 0, 1, 1),
  card("more", text, 0, 2, 2, 2),
  card("wide", text, 2, 2, 3, 3),
];

describe("pack", () => {
  test("gives the same answer every time", () => {
    for (const columns of [5, 3, 2] as const) expect(packed(page, columns)).toEqual(packed(page, columns));
  });

  test("never overlaps two cards, at any board width", () => {
    for (const columns of [5, 3, 2] as const)
      expect(
        apart(
          packed(page, columns).map(([, place]) => place),
          columns,
        ),
        `${columns}`,
      ).toBe(true);
  });

  test("keeps the saved order where every card fits the next hole", () => {
    const rows = [card("a", text, 0, 0, 2, 2), card("b", text, 2, 0, 2, 2), card("c", text, 0, 2, 2, 2)];
    expect(packed(rows, 2).map(([name]) => name)).toEqual(["a", "b", "c"]);
  });

  test("keeps the desktop's order at every width: a card that does not fit wraps, and no later card goes ahead of it", () => {
    for (const columns of [5, 3, 2] as const)
      expect(
        packed(page, columns).map(([name]) => name),
        `${columns}`,
      ).toEqual(["intro", "links", "contact", "more", "wide"]);
    const gap = [card("wide", text, 0, 0, 4, 1), card("wider", text, 0, 1, 4, 1), card("small", contact, 4, 1, 1, 1)];
    for (const columns of [5, 3, 2] as const)
      expect(
        packed(gap, columns).map(([name]) => name),
        `${columns}`,
      ).toEqual(["wide", "wider", "small"]);
  });

  test("a card is cut to the board: a phone shows at most two columns and two rows of it", () => {
    expect(packed([card("wide", text, 0, 0, 5, 4)], 2)).toEqual([["wide", { x: 0, y: 0, w: 2, h: 2 }]]);
    expect(packed([card("wide", text, 0, 0, 5, 4)], 3)).toEqual([["wide", { x: 0, y: 0, w: 3, h: 4 }]]);
  });

  test("a card whose content reflows stretches into the holes beside it, within its type's limits", () => {
    for (const columns of [5, 3, 2] as const)
      for (const [name, place] of packed(page, columns)) {
        const rules = page.find((each) => each.name === name)?.rules ?? text;
        expect(place.w, name).toBeLessThanOrEqual(Math.min(rules.max.w, columns));
        expect(place.h, name).toBeLessThanOrEqual(rules.max.h);
      }
    // Contact (at most three by one) is one cell wide on the desktop and fills the row beside links on the tablet.
    expect(packed(page, 3).find(([name]) => name === "contact")?.[1]).toEqual({ x: 1, y: 2, w: 2, h: 1 });
  });

  test("a text card never stretches", () => {
    expect(packed([card("only", text, 0, 0, 2, 2)], 3)).toEqual([["only", { x: 0, y: 0, w: 2, h: 2 }]]);
  });
});

describe("pack on a phone", () => {
  test("a card that reflows stretches past the phone's two rows, within its type's limit", () => {
    // Phone: links (0,0) 1x2, contact (1,0), more links (1,1) 1x2; the hole at (0,2) fits no text card, which goes
    // to row 3, so the first links card stretches down into the hole.
    const cards = [
      card("links", links, 0, 0, 1, 4),
      card("contact", contact, 1, 0, 1, 1),
      card("more links", links, 2, 0, 1, 4),
      card("text", text, 3, 0, 2, 2),
    ];
    const places = packed(cards, 2);
    expect(places[0]).toEqual(["links", { x: 0, y: 0, w: 1, h: 3 }]);
    expect(
      apart(
        places.map(([, place]) => place),
        2,
      ),
    ).toBe(true);
  });
});

describe("pack a filtered desktop board", () => {
  test("visible cards fill the first available cells without reserving hidden cards' places", () => {
    const cards = [card("hidden", text, 0, 0, 3, 2), card("visible", text, 3, 0, 2, 2), card("more", text, 2, 2, 3, 3)];
    const visible = cards.filter(({ name }) => name !== "hidden");
    expect(packed(visible, 5)).toEqual([
      ["visible", { x: 0, y: 0, w: 2, h: 2 }],
      ["more", { x: 2, y: 0, w: 3, h: 3 }],
    ]);
  });

  test("preserves desktop card sizes and leaves the saved editor layout untouched", () => {
    const cards = [card("tall", text, 3, 0, 2, 4), card("wide", text, 2, 4, 3, 2)];
    const desktop = inDisplayOrder(
      arrange(
        cards,
        (each) => each.layout,
        (each) => each.rules,
      ),
    );
    const saved = structuredClone(cards);
    const arranged = structuredClone(desktop);
    const result = pack(desktop, 5, (each) => each.rules);

    expect(result.map(({ item, place }) => [item.name, place])).toEqual([
      ["tall", { x: 0, y: 0, w: 2, h: 4 }],
      ["wide", { x: 2, y: 0, w: 3, h: 2 }],
    ]);
    expect(cards).toEqual(saved);
    expect(desktop).toEqual(arranged);
  });

  test("does not stretch fixed-size cards merely to fill an unfillable gap", () => {
    expect(packed([card("first", text, 0, 0, 3, 2), card("second", text, 0, 2, 3, 2)], 5)).toEqual([
      ["first", { x: 0, y: 0, w: 3, h: 2 }],
      ["second", { x: 0, y: 2, w: 3, h: 2 }],
    ]);
    expect(packed([], 5)).toEqual([]);
  });
});

test("a page is drawn alike from the stored places and from those the API sends a reader", () => {
  const kinds = Object.values(CARD_TYPES);
  // A small generator with a fixed seed, so a failure repeats.
  let seed = 11;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let made = 0; made < 300; made += 1) {
    const stored = Array.from({ length: 1 + next(12) }, (_, at) =>
      card(`${at}`, kinds[next(kinds.length)] as CardRules, next(5), next(14), 1 + next(5), 1 + next(4)),
    );
    const sent = arrangeAlone(
      stored,
      (each) => each.layout,
      (each) => each.rules,
    ).map(({ item, place }) => ({ ...item, layout: place }));
    for (const columns of [5, 3, 2] as const) expect(packed(sent, columns)).toEqual(packed(stored, columns));
  }
});
