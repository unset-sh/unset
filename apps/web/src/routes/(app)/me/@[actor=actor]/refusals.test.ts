import { describe, expect, test } from "vitest";
import type { Sent } from "./drafts.ts";
import { problemsOf, reasonOf } from "./refusals.ts";

const edit = (id: string, text: string): Sent => ({ id, rkey: `r-${id}`, cid: "c", text });
const sent = new Map<string, Sent>([
  ["a", edit("a", "One")],
  ["b", edit("b", "Two")],
  ["c", { id: "c", rkey: "r-c", cid: "c", delete: true }],
  ["d", { id: "d", rkey: "r-d", cid: "c", restyle: true, surface: "filled" }],
  ["e", { id: "e", rkey: "r-e", cid: "c", place: true }],
]);

describe("problemsOf", () => {
  test("names the card at each index with its reason and words", () => {
    const found = problemsOf({ conflicts: [{ index: 0 }], refused: [{ index: 1, code: "document_empty" }] }, sent);
    expect(found.get("a")?.text).toBe("One");
    expect(found.get("a")?.reason).toMatch(/changed somewhere else.*Copy your words/);
    expect(found.get("b")?.reason).toBe(reasonOf("document_empty", true));
  });

  test("names a deleted, restyled or placed card too, with no words to keep", () => {
    const found = problemsOf(
      {
        conflicts: [{ index: 2 }],
        refused: [
          { index: 3, code: "surface_invalid" },
          { index: 4, code: "layout_invalid" },
        ],
      },
      sent,
    );
    expect(found.get("c")).toEqual({ reason: expect.stringMatching(/changed somewhere else/) });
    expect(found.get("c")?.reason).not.toMatch(/words/);
    expect(found.get("d")).toEqual({ reason: reasonOf("surface_invalid", false) });
    expect(found.get("d")?.reason).toMatch(/style/);
    expect(found.get("e")?.reason).toBe("This card couldn't be saved. Reload the page and try again.");
  });

  test("leaves out an index the save never sent", () => {
    expect(problemsOf({ conflicts: [{ index: 9 }], refused: [] }, sent).size).toBe(0);
  });

  test("a card both conflicted and refused keeps the conflict", () => {
    const found = problemsOf({ conflicts: [{ index: 0 }], refused: [{ index: 0, code: "page_full" }] }, sent);
    expect(found.get("a")?.reason).toMatch(/changed somewhere else/);
  });

  test("an unknown code gets the general reason", () => {
    expect(reasonOf("card_repeated", true)).toMatch(/couldn't be saved. Copy your words/);
    expect(reasonOf("card_repeated", false)).not.toMatch(/words/);
  });
});
