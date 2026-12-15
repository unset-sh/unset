// Reading leniently: a field that breaks the lexicon reads as absent, never as wider than the member chose.
import { expect, test } from "bun:test";
import { CARD_COLLECTION, cardRefs, pageIntact, parsedCard, parsedPage } from "../page/public-page.ts";
import { PAGE_COLLECTION } from "../page/visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const card = (rkey: string) => `at://${DID}/${CARD_COLLECTION}/${rkey}`;
const NOW = "2026-12-07T00:00:00.000Z";

test("a broken entry drops that card only, and a broken layout only its layout", () => {
  const stored = {
    $type: PAGE_COLLECTION,
    cards: [
      { uri: card("3jzfcijpj2z2a") },
      { uri: 7 },
      { uri: card("3jzfcijpj2z2b"), layout: { x: "left", y: 0, w: 1, h: 1 } },
    ],
    title: 12,
    createdAt: NOW,
  };
  expect(cardRefs(DID, stored).map((ref) => [ref.rkey, ref.layout])).toEqual([
    ["3jzfcijpj2z2a", undefined],
    ["3jzfcijpj2z2b", undefined],
  ]);
  expect(parsedPage(stored)).not.toHaveProperty("title");
  expect(pageIntact(stored)).toBe(false);
});

test("a broken visibility reads as owner-only, never as absent, on the page and on an entry", () => {
  const stored = {
    $type: PAGE_COLLECTION,
    visibility: 7,
    cards: [{ uri: card("3jzfcijpj2z2a"), visibility: ["public"] }],
    createdAt: NOW,
  };
  expect(parsedPage(stored)?.visibility).toBe("owner-only");
  expect(cardRefs(DID, stored)).toEqual([
    { uri: card("3jzfcijpj2z2a"), rkey: "3jzfcijpj2z2a", visibility: "owner-only" },
  ]);
});

test("a card keeps its content when another field is broken, and is lost only with its content", () => {
  const content = { $type: "sh.unset.md.defs#document", text: "Shore" };
  expect(parsedCard({ content, surface: 3, createdAt: "yesterday" }) as unknown).toEqual({
    $type: CARD_COLLECTION,
    content,
  });
  expect(parsedCard({ content: { ...content, text: 5 } })).toBeUndefined();
  expect(parsedCard("not a record")).toBeUndefined();
});
