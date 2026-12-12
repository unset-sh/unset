import { describe, expect, test } from "vitest";
import { fillFrom, readPreview, readable } from "./link-preview.ts";

const EMPTY = {
  uri: "https://news.example/a",
  title: "",
  description: "",
  published: "",
};

describe("fillFrom", () => {
  test("fills empty fields and leaves what the member typed", () => {
    const { fields, filled } = fillFrom(
      { ...EMPTY, title: "My own title" },
      {
        title: "Page title",
        description: "About it.",
        published: "2026-11-30",
      },
      {},
    );
    expect(fields).toEqual({
      ...EMPTY,
      title: "My own title",
      description: "About it.",
      published: "2026-11-30",
    });
    expect(filled).toEqual({
      description: "About it.",
      published: "2026-11-30",
    });
  });

  test("replaces what the last autofill wrote when the address changes", () => {
    const first = fillFrom(EMPTY, { title: "First" }, {});
    const second = fillFrom({ ...first.fields, uri: "https://news.example/b" }, { title: "Second" }, first.filled);
    expect(second.fields.title).toBe("Second");
  });
});

describe("readPreview", () => {
  const answering = (status: number, body: string, type = "application/json") =>
    (async () =>
      new Response(body, {
        status,
        headers: { "content-type": type },
      })) as unknown as typeof fetch;

  test("reads the fields, the day and the picture as a File", async () => {
    const read = await readPreview(
      " https://news.example/a ",
      "/me/link-previews",
      answering(
        200,
        JSON.stringify({
          title: "T",
          publishedAt: "2026-11-30T07:00:00.000Z",
          picture: { type: "image/png", data: "AQID" },
        }),
      ),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.preview.title).toBe("T");
    expect(read.preview.published).toBe("2026-11-30");
    expect(read.preview.picture?.type).toBe("image/png");
    const bytes = await read.preview.picture?.arrayBuffer();
    expect(bytes === undefined ? null : new Uint8Array(bytes)).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("a refusal reads as its message, and an unknown answer as unavailable", async () => {
    const unreadable = await readPreview("https://x.example/", "/u", answering(502, "link.unreadable\n", "text/plain"));
    expect(unreadable).toEqual({
      ok: false,
      message: "unset couldn't read that page. Fill in the title yourself.",
    });
    const odd = await readPreview("https://x.example/", "/u", answering(500, "<html>", "text/html"));
    expect(odd.ok).toBe(false);
  });

  test("only https addresses are readable", () => {
    expect(readable("https://x.example/a")).toBe(true);
    expect(readable("http://x.example/a")).toBe(false);
    expect(readable("x.example")).toBe(false);
  });
});
