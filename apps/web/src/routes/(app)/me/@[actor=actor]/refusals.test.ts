import { describe, expect, test } from "vitest";
import type { Sent } from "./drafts.ts";
import { problemsOf, reasonOf } from "./refusals.ts";

const edit = (id: string, text: string): Sent => ({ id, rkey: `r-${id}`, cid: "c", text });
const sent = new Map<string, Sent>([
  ["a", edit("a", "One")],
  ["b", edit("b", "Two")],
  ["c", { id: "c", rkey: "r-c", cid: "c", delete: true }],
]);

describe("problemsOf", () => {
  test("names the card at each index with its reason and words", () => {
    const found = problemsOf({ conflicts: [{ index: 0 }], refused: [{ index: 1, code: "document_empty" }] }, sent);
    expect(found.get("a")?.text).toBe("One");
    expect(found.get("a")?.reason).toMatch(/changed somewhere else/);
    expect(found.get("b")?.reason).toBe(reasonOf("document_empty"));
  });

  test("leaves out a delete and an index the save never sent", () => {
    const found = problemsOf({ conflicts: [{ index: 2 }, { index: 9 }], refused: [] }, sent);
    expect(found.size).toBe(0);
  });

  test("a card both conflicted and refused keeps the conflict", () => {
    const found = problemsOf({ conflicts: [{ index: 0 }], refused: [{ index: 0, code: "page_full" }] }, sent);
    expect(found.get("a")?.reason).toMatch(/changed somewhere else/);
  });

  test("an unknown code gets the general reason", () => {
    expect(reasonOf("card_repeated")).toMatch(/couldn't be saved/);
  });
});
