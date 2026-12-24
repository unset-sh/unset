import { expect, test } from "bun:test";
import { arrangeAlone, type CardLayout } from "./arrange.ts";
import { CARD_TYPES, type CardKind } from "./card-types.ts";

const KINDS = Object.keys(CARD_TYPES) as CardKind[];
type Card = { readonly kind: CardKind; readonly layout: CardLayout | null };
const places = (cards: readonly Card[]) =>
  arrangeAlone(
    cards,
    (card) => card.layout,
    (card) => CARD_TYPES[card.kind],
  ).map(({ place }) => place);

test("the places a reader gets are given again for themselves, whatever another app stored", () => {
  // A small generator with a fixed seed, so a failure repeats.
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let page = 0; page < 500; page += 1) {
    const cards = Array.from({ length: 1 + next(12) }, (): Card => ({
      kind: KINDS[next(KINDS.length)] as CardKind,
      layout: next(5) === 0 ? null : { x: next(8), y: next(14), w: 1 + next(7), h: 1 + next(6) },
    }));
    const drawn = places(cards);
    expect(places(cards.map((card, at) => ({ ...card, layout: drawn[at] as CardLayout })))).toEqual(drawn);
  }
});

test("a card left out leaves no gap, above the others or beside them", () => {
  const picture = (x: number, y: number, w: number): Card => ({ kind: "pictures", layout: { x, y, w, h: 1 } });
  const alone = [picture(0, 0, 2), picture(2, 0, 2), picture(0, 1, 4)];
  expect(places([picture(0, 3, 2), picture(3, 3, 2), picture(1, 4, 4)])).toEqual(places(alone));
  expect(places(alone)).toEqual(alone.map(({ layout }) => layout as CardLayout));
});
