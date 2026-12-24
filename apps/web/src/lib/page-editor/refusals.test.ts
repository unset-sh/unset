import { describe, expect, test } from "vitest";
import type { Sent } from "./drafts.ts";
import { placeOf, problemsOf, reasonOf, undeletedText } from "./refusals.ts";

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
    expect(found.get("c")).toEqual({ reason: expect.stringMatching(/changed somewhere else/) as string });
    expect(found.get("c")?.reason).not.toMatch(/words/);
    expect(found.get("d")).toEqual({ reason: reasonOf("surface_invalid", false) });
    expect(found.get("d")?.reason).toMatch(/style/);
    expect(found.get("e")).toEqual({ reason: reasonOf("layout_invalid", false) });
    expect(found.get("e")?.reason).toMatch(/size/);
  });

  test("leaves out an index the save never sent", () => {
    expect(problemsOf({ conflicts: [{ index: 9 }], refused: [] }, sent).size).toBe(0);
  });

  test("a card both conflicted and refused keeps the conflict", () => {
    const found = problemsOf({ conflicts: [{ index: 0 }], refused: [{ index: 0, code: "page_full" }] }, sent);
    expect(found.get("a")?.reason).toMatch(/changed somewhere else/);
  });

  test("names the field a content entry's refusal names, with the content it sent", () => {
    const content = { kind: "links" as const, items: [{ uri: "ftp://a.example/" }] };
    const withContent = new Map<string, Sent>([
      ["f", { id: "f", rkey: "r-f", cid: "c", content }],
      ["g", { id: "g", rkey: "r-g", cid: "c", content }],
    ]);
    const found = problemsOf(
      {
        conflicts: [{ index: 1 }],
        refused: [{ index: 0, code: "uri_scheme", field: "items/0/uri" }],
      },
      withContent,
    );
    expect(found.get("f")).toEqual({
      reason: reasonOf("uri_scheme", false),
      content: JSON.stringify(content),
      field: "items/0/uri",
    });
    expect(found.get("g")).toEqual({
      reason: expect.stringMatching(/changed somewhere else/) as string,
      content: JSON.stringify(content),
    });
  });

  test("a picture listed twice names that picture, so its tile can say why", () => {
    const content = { kind: "pictures" as const, images: [] };
    const sent = new Map<string, Sent>([["p", { id: "p", rkey: "r-p", cid: "c", content }]]);
    const found = problemsOf({ conflicts: [], refused: [{ index: 0, code: "image_repeat", field: "images/1" }] }, sent);
    expect(found.get("p")).toEqual({
      reason: "A picture is used more than once in this card. Remove the repeat, then save again.",
      content: JSON.stringify(content),
      field: "images/1",
    });
  });

  test("each content refusal code has its own reason", () => {
    const general = reasonOf("not_a_code", false);
    for (const code of [
      "kind_mismatch",
      "uri_scheme",
      "email_invalid",
      "image_new",
      "image_repeat",
      "text_too_long",
      "list_too_long",
      "content_invalid",
    ])
      expect(reasonOf(code, false), code).not.toBe(general);
  });

  test("an unknown code gets the general reason", () => {
    expect(reasonOf("card_repeated", true)).toMatch(/couldn't be saved. Copy your words/);
    expect(reasonOf("card_repeated", false)).not.toMatch(/words/);
  });

  test("an expired draft picture names its field and tells the member to add the picture again", () => {
    const content = { kind: "pictures" as const, images: [{ draft: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", alt: "" }] };
    const found = problemsOf(
      { conflicts: [], refused: [{ index: 0, code: "image_draft_missing", field: "images/0" }] },
      new Map([["p", { id: "p", rkey: "3p", cid: "cid-p", content }]]),
    );
    expect(found.get("p")).toEqual({
      reason: reasonOf("image_draft_missing", false),
      content: JSON.stringify(content),
      field: "images/0",
    });
    expect(reasonOf("image_draft_missing", false)).toMatch(/expired.*add it again/);
  });
});

describe("placeOf", () => {
  test("names the item and the part of it a refusal names", () => {
    expect(placeOf("items/3/uri")).toBe("Item 4, address");
    expect(placeOf("buttons/0/address")).toBe("Button 1, email address");
    expect(placeOf("images/1")).toBe("Picture 2");
    expect(placeOf("heading")).toBe("heading");
    expect(placeOf(undefined)).toBeUndefined();
  });
});

describe("a card the text checks refuse", () => {
  test("says only that the card can't be saved as it is, never why", () => {
    const reason = reasonOf("content_refused", true);
    expect(reason).toMatch(/can't be saved as it is/);
    expect(reason).not.toMatch(/abuse|list|address|report/i);
  });
});

test("a community's picture limit is said as such", () => {
  expect(reasonOf("image_limit", false)).toContain("as many pictures as it can today");
});

test("a deletion that did not finish says that unset shows the card to nobody else, and what happens next", () => {
  expect(undeletedText([])).toBe("");
  expect(undeletedText([{ again: true }])).toMatch(
    /^unset shows what you deleted to nobody else\. .*hasn't deleted it yet.*keeps trying/,
  );
  expect(undeletedText([{ again: true }, { again: false }])).toMatch(
    /^unset shows what you deleted to nobody else, .*refused.*Save to delete it again/,
  );
});
