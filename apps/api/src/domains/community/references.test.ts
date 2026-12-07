import { expect, test } from "bun:test";
import { unnamedCards } from "./references.ts";

const community = "did:plc:community";
const page = (...rkeys: string[]) => ({
  cards: rkeys.map((rkey) => ({ uri: `at://${community}/sh.unset.card/${rkey}` })),
  createdAt: "2026-12-07T00:00:00.000Z",
});

test("a card another page still names is not deleted with the edit", () => {
  expect(unnamedCards(community, [page("a"), page("b", "c")], ["a", "c", "d"])).toEqual(["d"]);
});

test("another account's card of the same key does not count as naming it", () => {
  const other = { cards: [{ uri: "at://did:plc:else/sh.unset.card/d" }], createdAt: "2026-12-07T00:00:00.000Z" };
  expect(unnamedCards(community, [other], ["d"])).toEqual(["d"]);
});

test("an unreadable page could name anything, so nothing is deleted", () => {
  expect(unnamedCards(community, [page("a"), { cards: "broken" }], ["d"])).toEqual([]);
});
