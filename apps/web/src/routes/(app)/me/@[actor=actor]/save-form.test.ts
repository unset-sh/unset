import { describe, expect, test } from "vitest";
import { draftsOfForm } from "./save-form.ts";

type Entry = { rkey: string; cid: string; text: string; layout?: string; surface?: string; delete?: string };

function form(...entries: Entry[]): FormData {
  const data = new FormData();
  for (const entry of entries) {
    data.append("rkey", entry.rkey);
    data.append("cid", entry.cid);
    data.append("text", entry.text);
    data.append("layout", entry.layout ?? "");
    data.append("surface", entry.surface ?? "");
    data.append("delete", entry.delete ?? "");
  }
  return data;
}

describe("draftsOfForm", () => {
  test("reads edits, new cards, layouts, surfaces and deletes in order", () => {
    expect(
      draftsOfForm(
        form(
          { rkey: "3a", cid: "c1", text: "One\r\ntwo", layout: "1,0,3,1", surface: "outlined" },
          { rkey: "", cid: "", text: "New", layout: "none" },
          { rkey: "3b", cid: "c2", text: "", delete: "1" },
        ),
      ),
    ).toEqual([
      { rkey: "3a", cid: "c1", text: "One\ntwo", layout: { x: 1, y: 0, w: 3, h: 1 }, surface: "outlined" },
      { rkey: "", cid: "", text: "New", layout: null },
      { rkey: "3b", cid: "c2", delete: true },
    ]);
  });

  test("refuses fields that do not make an entry", () => {
    const refused: Entry[] = [
      { rkey: "3a", cid: "", text: "No CID" },
      { rkey: "3a", cid: "c1", text: "  " },
      { rkey: "3a", cid: "c1", text: "x", layout: "9,0,1,1" },
      { rkey: "3a", cid: "c1", text: "x", surface: "glass" },
      { rkey: "3a", cid: "c1", text: "x", delete: "yes" },
      { rkey: "", cid: "", text: "", delete: "1" },
      { rkey: "3a", cid: "c1", text: "words", delete: "1" },
      { rkey: "3a", cid: "c1", text: "", layout: "0,0,1,1", delete: "1" },
    ];
    for (const entry of refused) expect(draftsOfForm(form(entry)), JSON.stringify(entry)).toBeNull();
  });

  test("refuses fields repeated unevenly", () => {
    const data = form({ rkey: "3a", cid: "c1", text: "x" });
    data.append("surface", "plain");
    expect(draftsOfForm(data)).toBeNull();
    const old = new FormData();
    old.append("rkey", "3a");
    old.append("cid", "c1");
    old.append("text", "x");
    expect(draftsOfForm(old)).toBeNull();
  });
});
