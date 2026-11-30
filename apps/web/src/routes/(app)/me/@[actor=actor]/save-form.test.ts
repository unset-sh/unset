import { describe, expect, test } from "vitest";
import { draftsOfForm } from "./save-form.ts";

type Entry = { op?: string; rkey: string; cid: string; text?: string; layout?: string; surface?: string };

function form(...entries: Entry[]): FormData {
  const data = new FormData();
  for (const entry of entries) {
    data.append("op", entry.op ?? "edit");
    data.append("rkey", entry.rkey);
    data.append("cid", entry.cid);
    data.append("text", entry.text ?? "");
    data.append("layout", entry.layout ?? "");
    data.append("surface", entry.surface ?? "");
  }
  return data;
}

describe("draftsOfForm", () => {
  test("reads edits, new cards, places, layouts, surfaces and deletes in order", () => {
    expect(
      draftsOfForm(
        form(
          { rkey: "3a", cid: "c1", text: "One\r\ntwo", layout: "1,0,3,1", surface: "outlined" },
          { rkey: "", cid: "", text: "New" },
          { op: "place", rkey: "3c", cid: "c3", layout: "0,1,5,1" },
          { op: "place", rkey: "3d", cid: "c4" },
          { op: "delete", rkey: "3b", cid: "c2" },
        ),
      ),
    ).toEqual([
      { rkey: "3a", cid: "c1", text: "One\ntwo", layout: { x: 1, y: 0, w: 3, h: 1 }, surface: "outlined" },
      { rkey: "", cid: "", text: "New" },
      { rkey: "3c", cid: "c3", place: true, layout: { x: 0, y: 1, w: 5, h: 1 } },
      { rkey: "3d", cid: "c4", place: true },
      { rkey: "3b", cid: "c2", delete: true },
    ]);
  });

  test("refuses fields that do not make an entry", () => {
    const refused: Entry[] = [
      { rkey: "3a", cid: "", text: "No CID" },
      { rkey: "3a", cid: "c1", text: "  " },
      { rkey: "3a", cid: "c1", text: "x", layout: "9,0,1,1" },
      { rkey: "3a", cid: "c1", text: "x", layout: "none" },
      { rkey: "3a", cid: "c1", text: "x", surface: "glass" },
      { op: "remove", rkey: "3a", cid: "c1", text: "x" },
      { op: "delete", rkey: "", cid: "" },
      { op: "delete", rkey: "3a", cid: "c1", text: "words" },
      { op: "delete", rkey: "3a", cid: "c1", layout: "0,0,1,1" },
      { op: "place", rkey: "", cid: "" },
      { op: "place", rkey: "3a", cid: "c1", text: "words" },
      { op: "place", rkey: "3a", cid: "c1", surface: "plain" },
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
