import { lex } from "svelte-streamdown";
import { describe, expect, test } from "vitest";
import { displayMarkdown, emptyLines, hidePictureAddresses, httpHref, plainFootnotes } from "./display-markdown.ts";

/** Whether Streamdown's lexer reads a token of `type` anywhere in `markdown`, footnote bodies included. */
function reads(markdown: string, type: string): boolean {
  const seen = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some(seen)
      : typeof value === "object" && value !== null
        ? ("type" in value && value.type === type) ||
          ("lines" in value && Array.isArray(value.lines) && value.lines.some((line) => reads(String(line), type))) ||
          Object.values(value).some(seen)
        : false;
  return seen(lex(markdown));
}
const readsPicture = (markdown: string): boolean => reads(markdown, "image");

describe("display markdown", () => {
  test("an empty line the editor kept reads as an empty line, not as <br />", () => {
    expect(emptyLines("One\n\n<br />\n\nTwo")).toBe("One\n\n\u00a0\n\nTwo");
    expect(reads(emptyLines("One\n\n<br />\n\nTwo"), "html")).toBe(false);
    expect(emptyLines("```html\n<br />\n```\n\n`<br />`")).toBe("```html\n<br />\n```\n\n`<br />`");
    expect(emptyLines("One\n\n&#x20;\n\n&nbsp;\n\nTwo")).toBe("One\n\n\u00a0\n\n\u00a0\n\nTwo");
    expect(emptyLines("Tom &amp; Jerry\n\n`&nbsp;`")).toBe("Tom &amp; Jerry\n\n`&nbsp;`");
  });

  test("a picture is its description and a fenced sample keeps the address", () => {
    const shown = hidePictureAddresses(
      "![Shore](at://did:plc:abc/sh.unset.embed.image/one)\n\n```md\n![Keep](at://did:plc:abc/x)\n```",
    );
    expect(shown).toContain("Shore");
    expect(shown).not.toContain("sh.unset.embed.image");
    expect(shown).toContain("![Keep](at://did:plc:abc/x)");
  });

  test("every picture form marked reads becomes its description, with no address left", () => {
    for (const markdown of [
      "![r]\n\n[r]: <https://e.com/r.png>",
      "![r][]\n\n[r]: https://e.com/r.png",
      "![a [b [c]]](at://did:plc:x/y)",
      "![a](<at://did:plc:abc/x y>)",
      '![a](at://did:plc:abc/x "t \\" q)")',
      "![![b](at://did:plc:abc/x)](at://did:plc:abc/y)",
      "> quoted ![q](at://did:plc:abc/q)\n> more",
      "- item\n  ![li](at://did:plc:abc/l)",
      "| a |\n|---|\n| ![t](at://did:plc:abc/t) |",
      "[![in a link](at://did:plc:abc/k)](https://e.com)",
    ]) {
      const shown = hidePictureAddresses(markdown);
      expect(readsPicture(shown), markdown).toBe(false);
      expect(shown, markdown).not.toContain("at://");
    }
  });

  test("code and an escaped picture are left as written", () => {
    for (const markdown of [
      "Inline `![c](at://did:plc:abc/c)` code.",
      "Indented:\n\n    ![i](at://did:plc:abc/i)",
      "\\![a](https://e.com)",
    ]) {
      expect(hidePictureAddresses(markdown)).toBe(markdown);
    }
  });

  test("a picture over several quoted lines is hidden and a fenced sample elsewhere keeps its address", () => {
    const fence = "```\n![c](at://x)\n```";
    const shown = hidePictureAddresses(`${fence}\n\n> ![q\n> r](at://z)`);
    expect(readsPicture(shown)).toBe(false);
    expect(shown).not.toContain("at://z");
    expect(shown.startsWith(`${fence}\n\n> `)).toBe(true);
    expect(shown).toContain("q r");
  });

  test("a footnote is plain text where it was written, and code that looks like one is left alone", () => {
    expect(plainFootnotes("See[^1] here.\n\n[^1]: The note.")).toBe("See\\[^1] here.\n\n\\[^1]: The note.");
    expect(plainFootnotes("> quote[^n]\n>\n> [^n]: nested")).toBe("> quote\\[^n]\n>\n> \\[^n]: nested");
    for (const markdown of ["Inline `[^1]` code.", "```\n[^1]: in a fence\n```", "No footnote [^ here]."]) {
      expect(plainFootnotes(markdown)).toBe(markdown);
    }
  });

  test("a picture in a footnote is hidden and no footnote is left to open", () => {
    for (const markdown of [
      "See[^1] and more.\n\n[^1]: Body ![p](at://did:plc:abc/p)\n\nAfter.",
      "> quote[^n]\n>\n> [^n]: nested ![p](at://did:plc:abc/n)",
      "- item[^l]\n\n[^l]: a\n    ![p](at://did:plc:abc/l)",
    ]) {
      const shown = displayMarkdown(markdown) ?? expect.unreachable("an ordinary text is within the limit");
      expect(reads(shown, "footnoteRef"), markdown).toBe(false);
      expect(readsPicture(shown), markdown).toBe(false);
      expect(shown, markdown).not.toContain("at://");
      // Alone, the picture pass still never leaves a picture in a footnote's body.
      expect(readsPicture(hidePictureAddresses(markdown)), markdown).toBe(false);
    }
  });

  test("only an absolute http(s) address is a link", () => {
    expect(httpHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(httpHref("javascript:alert(1)")).toBeUndefined();
    expect(httpHref("/login")).toBeUndefined();
    expect(httpHref(" https://example.com")).toBeUndefined();
  });
});
