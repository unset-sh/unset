import { describe, expect, test } from "bun:test";
import { saveDocument } from "./save-document.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const SHORE = `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2a`;

const card = (text: string) => ({
  $type: "sh.unset.card",
  content: {
    $type: "sh.unset.md.defs#document",
    text,
    images: [{ image: { uri: SHORE, cid: CID }, alt: "A shoreline" }],
  },
  createdAt: "2026-11-25T15:00:00.000Z",
});

describe("saveDocument", () => {
  test("replaces the text and keeps the listed image the text shows", () => {
    const existing = card(`![](${SHORE})`);
    const text = `A day on the coast. ![](${SHORE})`;
    expect(saveDocument(existing, text)).toEqual({
      ok: true,
      record: { ...existing, content: { ...existing.content, text } },
    });
  });

  test.each(["A day on the coast.", `Not a picture: \`![](${SHORE})\``])(
    "no longer lists an image the text does not show: %s",
    (text) => {
      const existing = card(`![](${SHORE})`);
      const { images: _gone, ...content } = existing.content;
      expect(saveDocument(existing, text)).toEqual({
        ok: true,
        record: { ...existing, content: { ...content, text } },
      });
    },
  );

  test("strips bidirectional controls and zero width characters from the saved text", () => {
    const existing = card("Shore");
    const saved = saveDocument(existing, "a\u202Eb\u200Bc");
    expect(saved.ok && (saved.record.content as { text: string }).text).toBe("abc");
  });

  test("an https picture, blank text, and a card that is not markdown are refused", () => {
    const existing = card("Shore");
    expect(saveDocument(existing, "![x](https://example.com/a.webp)").ok).toBe(false);
    expect(saveDocument(existing, "![x](https://example.com/a.webp)")).toEqual({ ok: false, code: "image_address" });
    expect(saveDocument(existing, "  ")).toEqual({ ok: false, code: "document_empty" });
    expect(
      saveDocument({ $type: "sh.unset.card", content: { $type: "sh.unset.card.links", links: [] } }, "Shore"),
    ).toEqual({
      ok: false,
      code: "document_invalid",
    });
  });
});
