// card-pictures.ts: a picture is found and taken out wherever a card holds it, its text included.
import { describe, expect, test } from "bun:test";
import { imageUris, renamedCard, withImages, withoutImages } from "./card-pictures.ts";

const uri = (rkey: string) => `at://did:plc:pictures/sh.unset.embed.image/${rkey}`;
const use = (rkey: string) => ({ image: { uri: uri(rkey), cid: `cid-${rkey}` }, alt: "" });

describe("imageUris and withoutImages", () => {
  test("find and drop a picture wherever a card holds it", () => {
    const projects = { $type: "sh.unset.card.projects", items: [{ title: "A", image: use("a") }, { title: "B" }] };
    expect([...imageUris(projects)]).toEqual([uri("a")]);
    expect(withoutImages(projects, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.projects",
      items: [{ title: "A" }, { title: "B" }],
    });
    const pictures = { $type: "sh.unset.card.pictures", images: [use("a"), use("b")] };
    expect(withoutImages(pictures, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.pictures",
      images: [use("b")],
    });
  });

  test("a markdown card loses the picture from its text too", () => {
    const doc = {
      $type: "sh.unset.md.defs#document",
      text: `Before ![shore](${uri("a")}) after ![b](${uri("b")})`,
      images: [use("a"), use("b")],
    };
    expect(withoutImages(doc, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.md.defs#document",
      text: `Before  after ![b](${uri("b")})`,
      images: [use("b")],
    });
  });

  test("a text that still names the picture another way is refused", () => {
    const doc = { $type: "sh.unset.md.defs#document", text: `![shore][a]\n\n[a]: ${uri("a")}`, images: [use("a")] };
    expect(withoutImages(doc, new Set([uri("a")]))).toBeUndefined();
  });
});

describe("withImages and renamedCard", () => {
  const to = new Map([
    [uri("a"), { uri: uri("moved"), cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi" }],
  ]);
  const textOf = (text: string) =>
    (withImages({ $type: "sh.unset.md.defs#document", text, images: [use("a")] }, to) as { text: string }).text;

  test("only where the text shows the picture its address changes", () => {
    const [from, next] = [uri("a"), uri("moved")];
    const same = [`See ${from}.`, `\`![x](${from})\``, `[a link](${from})`, `![b](${uri("ab")})`];
    const code = `\n\n    ![x](${from})\n\n`;
    expect(textOf(`![x](${from}) ${same.join(" ")}${code}![y](<${from}> "t") ![z][r]\n\n[r]: ${from}`)).toBe(
      `![x](${next}) ${same.join(" ")}${code}![y](<${next}> "t") ![z][r]\n\n[r]: ${next}`,
    );
  });

  test("a card that would break the lexicon by it is refused, and one that broke it before is not", () => {
    const strong = {
      image: { uri: uri("a"), cid: "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi" },
      alt: "",
    };
    const document = (text: string) => ({
      $type: "sh.unset.card",
      content: { $type: "sh.unset.md.defs#document", text, images: [strong] },
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const shown = `![x](${uri("a")}) `;
    const fits = document(shown.padEnd(100, "a "));
    expect(renamedCard(fits, to)).toEqual({ ...fits, content: withImages(fits.content, to) });
    const full = document(`${shown}${"word ".repeat(4000)}`.slice(0, 20_000));
    expect(renamedCard(full, to)).toBeUndefined();
    const broken = { ...fits, content: { $type: "sh.unset.card.pictures", images: "none", more: strong } };
    expect(renamedCard(broken, to)).toMatchObject({ content: { more: { image: { uri: uri("moved") } } } });
  });
});
