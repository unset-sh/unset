import { describe, expect, test } from "vitest";
import { readMarkdownFile } from "./markdown-file.ts";

describe("readMarkdownFile", () => {
  test("reads a file of up to 256 KB as text", async () => {
    expect(await readMarkdownFile(new File(["# Hello\n\nWörds."], "notes.md"))).toEqual({ text: "# Hello\n\nWörds." });
    expect(await readMarkdownFile(new File(["a".repeat(256 * 1024)], "full.md"))).toEqual({
      text: "a".repeat(256 * 1024),
    });
  });

  test("refuses a file over 256 KB without reading it", async () => {
    expect(await readMarkdownFile(new File(["a".repeat(256 * 1024 + 1)], "big.md"))).toEqual({
      refusal: "big.md is over 256 KB. Pick a smaller file.",
    });
  });

  test("refuses a file with a NUL character, which is not text", async () => {
    expect(
      await readMarkdownFile(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])], "photo.md")),
    ).toEqual({
      refusal: "photo.md is not a text file. Pick a Markdown or text file.",
    });
  });

  test("says so when the browser cannot read the file", async () => {
    const unreadable = new File(["x"], "gone.md");
    unreadable.text = () => Promise.reject(new DOMException("gone", "NotReadableError"));
    expect(await readMarkdownFile(unreadable)).toEqual({
      refusal: "gone.md could not be read. Pick it again, or another file.",
    });
  });
});
