import { describe, expect, test } from "vitest";
import { hidePictureAddresses, httpHref } from "./display-markdown.ts";

describe("display markdown", () => {
  test("a picture is its description and a fenced sample keeps the address", () => {
    const shown = hidePictureAddresses(
      "![Shore](at://did:plc:abc/sh.unset.embed.image/one)\n\n```md\n![Keep](at://did:plc:abc/x)\n```",
    );
    expect(shown).toContain("Shore");
    expect(shown).not.toContain("sh.unset.embed.image");
    expect(shown).toContain("![Keep](at://did:plc:abc/x)");
  });

  test("only an absolute http(s) address is a link", () => {
    expect(httpHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(httpHref("javascript:alert(1)")).toBeUndefined();
    expect(httpHref("/login")).toBeUndefined();
    expect(httpHref(" https://example.com")).toBeUndefined();
  });
});
