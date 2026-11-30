import { lex } from "svelte-streamdown";
import { describe, expect, test } from "vitest";
import { hidePictureAddresses, httpHref } from "./display-markdown.ts";

/** Whether Streamdown's lexer reads a picture anywhere in `markdown`. */
function readsPicture(markdown: string): boolean {
  const seen = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some(seen)
      : typeof value === "object" && value !== null
        ? ("type" in value && value.type === "image") ||
          Object.values(value).some((child) => Array.isArray(child) && seen(child))
        : false;
  return seen(lex(markdown));
}

describe("display markdown", () => {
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

  test("only an absolute http(s) address is a link", () => {
    expect(httpHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(httpHref("javascript:alert(1)")).toBeUndefined();
    expect(httpHref("/login")).toBeUndefined();
    expect(httpHref(" https://example.com")).toBeUndefined();
  });
});
