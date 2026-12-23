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

  const document = (text: string) => ({ $type: "sh.unset.md.defs#document", text, images: [use("a"), use("b")] });
  const without = (text: string) =>
    (withoutImages(document(text), new Set([uri("a")])) as { text: string } | undefined)?.text;

  test.each([
    ["after image syntax in code", "The syntax starts with `![` and this explanation matters. ", " End."],
    ["after an escaped one", "Write \\![ like so, ", "\n\nEnd."],
    ["after one that never ends", "Odd ![ here and ![ there ", "\ttail"],
    ["after a fenced one", "```\n![\n```\n\n", "\n"],
    [
      "next to its own address in words, code and a link",
      `See ${uri("a")}, \`![x](${uri("a")})\`, [l](${uri("a")}) `,
      "!",
    ],
    ["between other pictures", `![b](${uri("b")}) `, `![b](${uri("b")})`],
    ["with entities, line ends and spaces kept", "a &amp; b  \r\nc\u00a0", "  \r\n<b>d</b>"],
  ])("a picture %s goes, and every other byte stays", (_name, before, after) => {
    for (const shown of [
      `![Photo](${uri("a")})`,
      `![A [nested] *one*](${uri("a")})`,
      `![x](<${uri("a")}> 'It\\'s (one)')`,
      `![x]( ${uri("a")} "a) \\" b" )`,
      `![](${uri("a")} (title))`,
    ])
      expect(without(`${before}${shown}${after}`)).toBe(before + after);
  });

  test.each([
    ["one long word of the letter x", "x".repeat(79_000)],
    ["openings of pictures that never end", "![".repeat(39_500)],
    ["backslashes", "\\".repeat(79_000)],
    ["titles that never end", `](${uri("a")} "`.repeat(1_100)],
  ])("a picture after %s is cut out or refused, soon and in little memory", (_what, before) => {
    const text = `${before}\n\n![x](${uri("a")})`;
    const began = performance.now();
    const left = without(text);
    expect(performance.now() - began).toBeLessThan(1_000);
    if (left !== undefined) expect(left).toBe(`${before}\n\n`);
  });

  test("a text with more openings of pictures than any card has is refused", () => {
    expect(without(`${"\\![ ".repeat(2_000)}![x](${uri("a")})`)).toBe("\\![ ".repeat(2_000));
    expect(without(`${"![ ".repeat(2_000)}![x](${uri("a")})`)).toBeUndefined();
  });

  test("a picture's description is plain words, whatever syntax is in it", () => {
    const inside = `![a ![b](${uri("a")})](${uri("b")})`;
    expect(without(inside)).toBe(inside);
    expect(without(`Before ![a ![b](${uri("b")})](${uri("a")}) after`)).toBe("Before  after");
  });

  test.each([["that a link would become a picture without", `!![x](${uri("a")})[b](${uri("b")})`]])(
    "a text with a picture %s is refused",
    (_name, text) => {
      expect(without(text)).toBeUndefined();
    },
  );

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
