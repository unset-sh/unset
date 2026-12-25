import { isValidTid } from "@atproto/syntax";
import { describe, expect, test } from "vitest";
import { draftsOfForm, opOf } from "./save-form.ts";

type Entry = {
  op?: string;
  rkey: string;
  cid: string;
  text?: string;
  layout?: string;
  surface?: string;
  content?: string;
  key?: string;
  audience?: string;
  from?: string;
  pictures?: string;
};

const links = { kind: "links", items: [{ uri: "https://a.example/", label: "A" }] } as const;
const linksJson = JSON.stringify(links);

function form(...entries: Entry[]): FormData {
  const data = new FormData();
  for (const entry of entries) {
    data.append("op", entry.op ?? "edit");
    data.append("rkey", entry.rkey);
    data.append("cid", entry.cid);
    data.append("text", entry.text ?? "");
    data.append("layout", entry.layout ?? "");
    data.append("surface", entry.surface ?? "");
    data.append("content", entry.content ?? "");
    data.append("key", entry.key ?? "");
    data.append("audience", entry.audience ?? "");
    data.append("from", entry.from ?? "");
    data.append("pictures", entry.pictures ?? "");
  }
  return data;
}

const KEY = "3jzfcijpj2z2k";

describe("the key of a new card", () => {
  test("goes with its text or content", () => {
    expect(
      draftsOfForm(
        form(
          { rkey: "", cid: "", key: KEY, text: "New" },
          { op: "content", rkey: "", cid: "", key: KEY, content: linksJson },
        ),
      ),
    ).toEqual([
      { rkey: "", cid: "", key: KEY, text: "New" },
      { rkey: "", cid: "", key: KEY, content: links },
    ]);
  });

  test("is never made up for a form without one", () => {
    for (const rkey of ["", "3a"]) {
      const old = form({ rkey, cid: rkey === "" ? "" : "c1", text: "New" });
      old.delete("key");
      expect(draftsOfForm(old)).toBeNull();
    }
    expect(draftsOfForm(new FormData())).toEqual([]);
  });

  test("is a TID, and only a new card has one", () => {
    expect(draftsOfForm(form({ rkey: "", cid: "", key: "self", text: "New" }))).toBeNull();
    expect(draftsOfForm(form({ rkey: "", cid: "", key: "", text: "New" }))).toBeNull();
    expect(draftsOfForm(form({ rkey: "3a", cid: "c1", key: KEY, text: "Edit" }))).toBeNull();
    const uneven = form({ rkey: "", cid: "", text: "One" }, { rkey: "", cid: "", text: "Two" });
    uneven.delete("key");
    uneven.append("key", KEY);
    expect(draftsOfForm(uneven)).toBeNull();
  });

  // The form checks a pattern of its own: this module is in the editor too, and the package would go to the browser.
  test("is what the protocol's own check takes", () => {
    const near = [
      "jzzzzzzzzzzzz",
      "kzzzzzzzzzzzz",
      "3jzfcijpj2z2",
      "3jzfcijpj2z2kk",
      "3jzfcijpj2z21",
      KEY.toUpperCase(),
    ];
    for (const key of [KEY, "2222222222222", "3jzf-cij-pj2z-2k", `${KEY}\n`, ...near])
      expect(draftsOfForm(form({ rkey: "", cid: "", key, text: "New" })) !== null, key).toBe(isValidTid(key));
  });
});

describe("the versions of the pictures a text shows", () => {
  const picture = { uri: "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/sh.unset.embed.image/a", cid: "bafyreiaaaa" };
  const read = (pictures: string, op = "edit") =>
    draftsOfForm(form({ op, rkey: "3a", cid: "c1", text: op === "edit" ? "Words" : "", pictures }));

  test("go with its words, and may be missing from an older page's form", () => {
    expect(read(JSON.stringify([picture]))).toEqual([{ rkey: "3a", cid: "c1", text: "Words", pictures: [picture] }]);
    expect(read("")).toEqual([{ rkey: "3a", cid: "c1", text: "Words" }]);
    const old = form({ rkey: "3a", cid: "c1", text: "Words" });
    old.delete("pictures");
    expect(draftsOfForm(old)).toEqual([{ rkey: "3a", cid: "c1", text: "Words" }]);
  });

  test("are refused when they are no such list, or on an entry without words", () => {
    const many = Array.from({ length: 101 }, () => picture);
    for (const bad of ["x", "{}", "[]", "[null]", JSON.stringify([{ uri: picture.uri }]), JSON.stringify(many)])
      expect(read(bad)).toBeNull();
    expect(read(JSON.stringify([{ ...picture, more: 1 }]))).toBeNull();
    expect(read(JSON.stringify([picture]), "place")).toBeNull();
  });
});

describe("where the editor opened a card it moves", () => {
  const at = { x: 1, y: 0, w: 2, h: 2 };
  test("goes with the new place, as every place the card may be at", () => {
    const moved = (from: string) =>
      draftsOfForm(form({ op: "place", rkey: "3a", cid: "c1", layout: "0,0,2,2", from }))?.[0];
    expect(moved("1,0,2,2")).toMatchObject({ from: [at] });
    expect(moved("none")).toMatchObject({ from: [null] });
    expect(moved("none;1,0,2,2")).toMatchObject({ from: [null, at] });
    expect(moved("")).not.toHaveProperty("from");
    for (const bad of ["1,0", "none;", "none;none;none"]) expect(moved(bad)).toBeUndefined();
  });

  test("is refused without a new place, and may be missing from an older page's form", () => {
    expect(draftsOfForm(form({ op: "place", rkey: "3a", cid: "c1", from: "none" }))).toBeNull();
    const old = form({ op: "place", rkey: "3a", cid: "c1", layout: "1,0,2,2" });
    old.delete("from");
    expect(draftsOfForm(old)).toEqual([{ rkey: "3a", cid: "c1", place: true, layout: at }]);
  });
});

describe("whom the editor showed as reading a card", () => {
  test("goes with the text or content it writes, and is a level this version knows", () => {
    const [text, content] = [
      { rkey: "3a", cid: "c1", text: "New", audience: "friends" },
      { op: "content", rkey: "", cid: "", key: KEY, content: linksJson, audience: "only-me" },
    ];
    expect(draftsOfForm(form(text, content))).toEqual([
      { rkey: "3a", cid: "c1", audience: "friends", text: "New" },
      { rkey: "", cid: "", key: KEY, audience: "only-me", content: links },
    ]);
    expect(draftsOfForm(form({ ...text, audience: "everyone" }))).toBeNull();
    expect(draftsOfForm(form({ op: "delete", rkey: "3a", cid: "c1", audience: "friends" }))).toBeNull();
  });

  test("may be missing from a form of a page opened before entries named it, and is then not made up", () => {
    const old = form({ rkey: "3a", cid: "c1", text: "New" });
    old.delete("audience");
    expect(draftsOfForm(old)).toEqual([{ rkey: "3a", cid: "c1", text: "New" }]);
  });
});

describe("draftsOfForm", () => {
  test("reads edits, new cards, places, layouts, surfaces and deletes in order", () => {
    expect(
      draftsOfForm(
        form(
          { rkey: "3a", cid: "c1", text: "One\r\ntwo", layout: "1,0,3,1", surface: "outlined" },
          { rkey: "", cid: "", key: KEY, text: "New" },
          { op: "place", rkey: "3c", cid: "c3", layout: "0,1,5,1" },
          { op: "place", rkey: "3d", cid: "c4" },
          { op: "restyle", rkey: "3e", cid: "c5", surface: "plain" },
          { op: "restyle", rkey: "3f", cid: "c6", surface: "outlined", layout: "0,2,2,1" },
          { op: "content", rkey: "3g", cid: "c7", content: linksJson },
          { op: "content", rkey: "3h", cid: "c8", content: linksJson, layout: "0,3,2,2" },
          { op: "content", rkey: "3i", cid: "c9", content: linksJson, surface: "outlined" },
          { op: "delete", rkey: "3b", cid: "c2" },
        ),
      ),
    ).toEqual([
      { rkey: "3a", cid: "c1", text: "One\ntwo", layout: { x: 1, y: 0, w: 3, h: 1 }, surface: "outlined" },
      { rkey: "", cid: "", key: KEY, text: "New" },
      { rkey: "3c", cid: "c3", place: true, layout: { x: 0, y: 1, w: 5, h: 1 } },
      { rkey: "3d", cid: "c4", place: true },
      { rkey: "3e", cid: "c5", restyle: true, surface: "plain" },
      { rkey: "3f", cid: "c6", restyle: true, surface: "outlined", layout: { x: 0, y: 2, w: 2, h: 1 } },
      { rkey: "3g", cid: "c7", content: links },
      { rkey: "3h", cid: "c8", content: links, layout: { x: 0, y: 3, w: 2, h: 2 } },
      { rkey: "3i", cid: "c9", content: links, surface: "outlined" },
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
      { op: "restyle", rkey: "", cid: "", surface: "plain" },
      { op: "restyle", rkey: "3a", cid: "c1" },
      { op: "restyle", rkey: "3a", cid: "c1", surface: "glass" },
      { op: "restyle", rkey: "3a", cid: "c1", surface: "plain", text: "words" },
      { op: "restyle", rkey: "3a", cid: "c1", surface: "plain", content: linksJson },
      { rkey: "3a", cid: "c1", text: "words", content: linksJson },
      { op: "content", rkey: "", cid: "c1", content: linksJson },
      { op: "content", rkey: "3a", cid: "", content: linksJson },
      { op: "content", rkey: "", cid: "", key: KEY, content: JSON.stringify({ kind: "article", uri: "", title: "" }) },
      { op: "content", rkey: "3a", cid: "c1" },
      { op: "content", rkey: "3a", cid: "c1", content: "{" },
      { op: "content", rkey: "3a", cid: "c1", content: JSON.stringify({ ...links, show: "grid" }) },
      {
        op: "content",
        rkey: "3a",
        cid: "c1",
        content: JSON.stringify({ kind: "links", items: [{ uri: "ftp://a.example/" }] }),
      },
      {
        op: "content",
        rkey: "3a",
        cid: "c1",
        content: JSON.stringify({ kind: "contact", buttons: [{ type: "email", address: "a@b.co?cc=c@d.co" }] }),
      },
      { op: "content", rkey: "3a", cid: "c1", content: linksJson, text: "words" },
      { op: "content", rkey: "3a", cid: "c1", content: linksJson, surface: "glass" },
      { op: "content", rkey: "3a", cid: "c1", content: linksJson, layout: "none" },
    ];
    for (const entry of refused) expect(draftsOfForm(form(entry)), JSON.stringify(entry)).toBeNull();
  });

  test("reads a new card of every kind but text, with no rkey or CID, its lists empty", () => {
    const contents = [
      { kind: "pictures", images: [] },
      { kind: "links", items: [] },
      { kind: "contact", buttons: [] },
      { kind: "code", text: "" },
      { kind: "projects", items: [] },
      { kind: "skills", items: [] },
      { kind: "article", uri: "https://a.example/post", title: "On bridges" },
    ];
    const entries = contents.map((content, at) => ({
      op: "content",
      rkey: "",
      cid: "",
      key: KEY,
      content: JSON.stringify(content),
      layout: `0,${at},2,1`,
      surface: "outlined",
    }));
    expect(draftsOfForm(form(...entries))).toEqual(
      contents.map((content, at) => ({
        rkey: "",
        cid: "",
        key: KEY,
        content,
        layout: { x: 0, y: at, w: 2, h: 1 },
        surface: "outlined",
      })),
    );
  });

  test("reads a skills, projects or code card's content, a project's picture kept", () => {
    const skills = { kind: "skills", items: ["Svelte"] };
    const projects = {
      kind: "projects",
      show: "titles",
      items: [{ title: "Bridge", image: { image: { uri: "at://did:plc:a/sh.unset.image/1", cid: "bafy" }, alt: "" } }],
    };
    const code = { kind: "code", fileName: "a.css", text: "a {}" };
    expect(
      draftsOfForm(
        form(
          { op: "content", rkey: "3a", cid: "c1", content: JSON.stringify(skills) },
          { op: "content", rkey: "3b", cid: "c2", content: JSON.stringify(projects) },
          { op: "content", rkey: "3c", cid: "c3", content: JSON.stringify(code), surface: "plain" },
        ),
      ),
    ).toEqual([
      { rkey: "3a", cid: "c1", content: skills },
      { rkey: "3b", cid: "c2", content: projects },
      { rkey: "3c", cid: "c3", content: code, surface: "plain" },
    ]);
    expect(
      draftsOfForm(form({ op: "content", rkey: "3a", cid: "c1", content: JSON.stringify({ kind: "code" }) })),
    ).toBeNull();
  });

  test("reads a pictures card's content with each image use exactly as sent", () => {
    const use = {
      image: { uri: "at://did:plc:a/sh.unset.image/1", cid: "bafy" },
      alt: "A bridge",
      crop: { aspect: "2:1", x: 0, y: 4, width: 160, height: 90 },
    };
    const pictures = { kind: "pictures", images: [use, { image: use.image, alt: "" }], show: "mosaic" };
    const json = JSON.stringify(pictures);
    const read = draftsOfForm(form({ op: "content", rkey: "3a", cid: "c1", content: json }));
    expect(read).toEqual([{ rkey: "3a", cid: "c1", content: pictures }]);
    expect(JSON.stringify(read?.[0] && "content" in read[0] ? read[0].content : null)).toBe(json);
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

describe("opOf", () => {
  test("names each entry's op as draftsOfForm reads it back", () => {
    const entries = [
      { rkey: "3a", cid: "c1", text: "One" },
      { rkey: "3b", cid: "c2", restyle: true as const, surface: "plain" as const },
      { rkey: "3c", cid: "c3", place: true as const },
      { rkey: "3d", cid: "c4", delete: true as const },
      { rkey: "3e", cid: "c5", content: links },
    ];
    expect(entries.map(opOf)).toEqual(["edit", "restyle", "place", "delete", "content"]);
    const data = form(
      ...entries.map((entry) => ({
        op: opOf(entry),
        rkey: entry.rkey,
        cid: entry.cid,
        text: "text" in entry ? entry.text : "",
        surface: "surface" in entry ? entry.surface : "",
        content: "content" in entry ? JSON.stringify(entry.content) : "",
      })),
    );
    expect(draftsOfForm(data)).toEqual(entries);
  });
});
