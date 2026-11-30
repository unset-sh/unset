// Image addresses in a markdown document and the image uses a gallery or document lists, against the generated
// sh.unset.md.defs and sh.unset.gallery lexicon code.
import { describe, expect, test } from "bun:test";
import { markdownImageDestinations, parseDocument, parseGallery } from "./document.ts";

const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const SHORE = "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/sh.unset.embed.image/3jzfcijpj2z2a";
const DUNE = "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/sh.unset.embed.image/3jzfcijpj2z2b";
const PROFILE = "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/sh.unset.actor.profile/self";
const REMOTE = "https://example.com/shore.webp";
const FENCE = "```";

const use = (uri: string) => ({ image: { uri, cid: CID }, alt: "A shoreline at dusk" });
const SQUARE = { aspect: "1:1", x: 2187, y: 0, width: 5625, height: 10000 } as const;

describe("markdownImageDestinations", () => {
  test("an image destination is returned, with or without a title or angle brackets", () => {
    expect(markdownImageDestinations(`![shore](${REMOTE})`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`a ![shore](${REMOTE} "Shore") b ![dune](<${DUNE}>)`)).toEqual([REMOTE, DUNE]);
    expect(markdownImageDestinations(`![shore](\n  ${REMOTE}\n)`)).toEqual([REMOTE]);
  });

  test("the same text in fenced code, in inline code, or as a link is not an image", () => {
    expect(markdownImageDestinations(`${FENCE}\n![shore](${REMOTE})\n${FENCE}`)).toEqual([]);
    expect(markdownImageDestinations(`${FENCE}md\n![shore](${REMOTE})\n${FENCE}${FENCE}\n`)).toEqual([]);
    expect(markdownImageDestinations(`\`![shore](${REMOTE})\``)).toEqual([]);
    expect(markdownImageDestinations(`\`\`a \` ![shore](${REMOTE})\`\``)).toEqual([]);
    expect(markdownImageDestinations(`[shore](${REMOTE})`)).toEqual([]);
    expect(markdownImageDestinations(`\\![shore](${REMOTE})`)).toEqual([]);
  });

  test("an unclosed fence runs to the end, as CommonMark reads it", () => {
    expect(markdownImageDestinations(`${FENCE}\n![shore](${REMOTE})`)).toEqual([]);
  });

  test("an image any reader would show is returned: with GFM tables or without, raw HTML parsed or not", () => {
    // A reader without GFM tables does not split the destination at the pipe.
    const table = "| a |\n|---|\n| ![shore](https://example.com/a|b.webp) |";
    expect(markdownImageDestinations(table)).toEqual(["https://example.com/a|b.webp"]);
    // A reader that does not recognize raw HTML reads the attribute and the block as markdown.
    expect(markdownImageDestinations(`<span title="![shore](${REMOTE})">x</span>`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`<div title="x">\n![shore](${REMOTE})\n</div>`)).toEqual([REMOTE]);
  });

  test("text that only looks like code is still read for images", () => {
    // A backtick in the info string means the line is not a fence.
    expect(markdownImageDestinations(`${FENCE} a\`b\n![shore](${REMOTE})\n${FENCE}`)).toEqual([REMOTE]);
    // Escaped backticks open no code span.
    expect(markdownImageDestinations(`\\\`![shore](${REMOTE})\\\``)).toEqual([REMOTE]);
    // A code span does not run across lines here, and a heading ends at its line.
    expect(markdownImageDestinations(`# \`title\n![shore](${REMOTE}) \``)).toEqual([REMOTE]);
    // An autolink or tag can hold the opening backtick.
    expect(markdownImageDestinations(`<https://example.com/\`>![shore](${REMOTE})\``)).toEqual([REMOTE]);
    // A fence inside a list item ends with the item, so an indented fence hides nothing.
    expect(markdownImageDestinations(`1. step\n\n   ${FENCE}\n![shore](${REMOTE})\n`)).toEqual([REMOTE]);
  });

  test("an image inside a link, or with brackets in its alt text, is found", () => {
    expect(markdownImageDestinations(`[![shore](${REMOTE})](${SHORE})`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`![a [low] tide](${REMOTE})`)).toEqual([REMOTE]);
  });

  test("a reference image is its definition's destination, wherever the definition is", () => {
    expect(markdownImageDestinations(`![shore][s]\n\n[s]: ${REMOTE}`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`![Shore][]\n\n[shore]: <${REMOTE}> "Shore"`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`![STRASSE]\n\n[straße]:\n  ${REMOTE}`)).toEqual([REMOTE]);
    expect(markdownImageDestinations(`![shore]\n\n> [shore]: ${REMOTE}`)).toEqual([REMOTE]);
    // The first definition of a label is the one CommonMark uses.
    expect(markdownImageDestinations(`![s][s]\n\n[s]: ${SHORE}\n[s]: ${REMOTE}`)).toEqual([SHORE]);
    expect(markdownImageDestinations(`[shore][s]\n\n[s]: ${REMOTE}`)).toEqual([]);
    expect(markdownImageDestinations(`![shore] has no definition`)).toEqual([]);
  });
});

describe("parseDocument", () => {
  test("a picture of a listed library image", () => {
    const raw = { text: `![shore](${SHORE})`, images: [use(SHORE)] };
    expect(parseDocument(raw)).toEqual({ ok: true, document: raw });
  });

  test("an image use keeps its crop's five fields", () => {
    const raw = {
      text: `![shore](${SHORE})`,
      images: [{ ...use(SHORE), crop: { $type: "sh.unset.embed.defs#crop", ...SQUARE } }],
    };
    expect(parseDocument(raw)).toEqual({
      ok: true,
      document: { text: raw.text, images: [{ ...use(SHORE), crop: SQUARE }] },
    });
  });

  test("an http(s) or blob: image address is refused", () => {
    for (const destination of [REMOTE, "http://example.com/shore.webp", "blob:https://example.com/0f1e2d"]) {
      expect(parseDocument({ text: `![shore](${destination})`, images: [use(SHORE)] })).toEqual({
        ok: false,
        code: "image_address",
      });
    }
  });

  test("an at:// address of another collection, or one not listed, is refused", () => {
    expect(parseDocument({ text: `![me](${PROFILE})`, images: [use(PROFILE)] })).toEqual({
      ok: false,
      code: "image_address",
    });
    expect(parseDocument({ text: `![me](${PROFILE})` })).toEqual({ ok: false, code: "image_address" });
    expect(parseDocument({ text: `![dune](${DUNE})`, images: [use(SHORE)] })).toEqual({
      ok: false,
      code: "image_address",
    });
  });

  test("a listed use that is not a library image record is refused", () => {
    expect(parseDocument({ text: "No pictures.", images: [use(PROFILE)] })).toEqual({
      ok: false,
      code: "image_address",
    });
  });

  test("a library image listed twice is refused", () => {
    expect(parseDocument({ text: `![shore](${SHORE})`, images: [use(SHORE), use(SHORE)] })).toEqual({
      ok: false,
      code: "image_repeat",
    });
  });

  test("fields the lexicon does not define are not returned", () => {
    const parsed = parseDocument({ text: "Plain text.", lineFingerprint: ["ab12"], images: [] });
    expect(parsed).toEqual({ ok: true, document: { text: "Plain text.", images: [] } });
    expect(parsed.ok && "lineFingerprint" in parsed.document).toBe(false);
  });

  test("a remote image inside a fence, with no images listed, is text", () => {
    const text = `Example:\n\n${FENCE}md\n![shore](${REMOTE})\n${FENCE}\n`;
    expect(parseDocument({ text })).toEqual({ ok: true, document: { text } });
  });

  test("a document the lexicon refuses, including a bad crop, is document_invalid", () => {
    for (const raw of [
      null,
      { images: [] },
      { text: 7 },
      { text: "a".repeat(20001) },
      { text: "x", images: [{ ...use(SHORE), crop: { ...SQUARE, width: 0.5 } }] },
      { text: "x", images: [{ image: { uri: SHORE }, alt: "" }] },
    ]) {
      expect(parseDocument(raw)).toEqual({ ok: false, code: "document_invalid" });
    }
  });
});

describe("parseGallery", () => {
  const gallery = <T>(images: readonly T[]) => ({
    $type: "sh.unset.gallery" as const,
    title: "Coast",
    images,
    createdAt: "2026-11-28T12:00:00.000Z",
  });

  test("a titled gallery of one library image", () => {
    const raw = gallery([use(SHORE)]);
    expect(parseGallery(raw)).toEqual({ ok: true, gallery: raw });
  });

  test("an image use keeps its crop's five fields and drops other fields", () => {
    const parsed = parseGallery({ ...gallery([{ ...use(SHORE), crop: SQUARE, note: "x" }]), layout: "grid" });
    expect(parsed).toEqual({ ok: true, gallery: gallery([{ ...use(SHORE), crop: SQUARE }]) });
  });

  test("the same library image twice is refused", () => {
    expect(parseGallery(gallery([use(SHORE), use(SHORE)]))).toEqual({ ok: false, code: "image_repeat" });
  });

  test("a gallery the lexicon refuses, or a use that is not a library image, is gallery_invalid", () => {
    for (const raw of [
      null,
      gallery([use(PROFILE)]),
      gallery(Array.from({ length: 101 }, (_, i) => use(`${SHORE}${i}`))),
      { ...gallery([use(SHORE)]), createdAt: undefined },
      { ...gallery([use(SHORE)]), title: "t".repeat(101) },
    ]) {
      expect(parseGallery(raw)).toEqual({ ok: false, code: "gallery_invalid" });
    }
  });
});
