// What a profile's stored markdown renders to on the server, through svelte/server's render() (Svelte 5.57.3), as
// the public page and the owner's preview render it.
import { render } from "svelte/server";
import { describe, expect, test } from "vitest";
import MarkdownDocument from "./markdown-document.svelte";

// Without the hydration markers, so the assertions read the markup.
const html = (content: string) =>
  render(MarkdownDocument, { props: { content } }).body.replaceAll(/<!--[\s\S]*?-->/g, "");

describe("MarkdownDocument", () => {
  test("an empty line the editor kept shows as an empty line, not as markup", () => {
    const out = html("One\n\n<br />\n\nTwo");
    expect(out).not.toContain("&amp;nbsp;");
    expect(out).not.toContain("&lt;br");
    expect(out).toMatch(/<p[^>]*>\u00a0<\/p>|<p[^>]*>&nbsp;<\/p>/);
  });

  test("raw HTML stays text", () => {
    const out = html("See <script>alert(1)</script> and <img src=x onerror=alert(1)> here.");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;script>");
  });

  test("only an http(s) link is a link; a javascript: link is its label", () => {
    const out = html("[home](https://example.com/a?b=1) or [bad](javascript:alert(1)) or [path](/logout)");
    expect(out).toContain('href="https://example.com/a?b=1"');
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain('href="/logout"');
    expect(out).toContain("bad");
    expect(out).toContain("path");
  });

  test("a picture is its description: no <img> and no address", () => {
    const out = html(
      "![Shore](at://did:plc:abc/sh.unset.embed.image/one) and ![Web](https://example.com/a.png) and ![Ref][r]\n\n[r]: https://example.com/b.png",
    );
    expect(out).toContain("Shore");
    expect(out).toContain("Web");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("at://");
    expect(out).not.toContain("example.com/a.png");
    expect(out).not.toContain("example.com/b.png");
    for (const markdown of [
      "![r]\n\n[r]: at://did:plc:abc/x",
      "![a [b]](at://did:plc:abc/x)",
      '![a](at://did:plc:abc/x "t)")',
      "![![b](at://did:plc:abc/x)](at://did:plc:abc/y)",
    ]) {
      const shown = html(markdown);
      expect(shown, markdown).not.toContain("at://");
      expect(shown, markdown).not.toContain("data-streamdown-image");
    }
  });

  test("a footnote is plain text, with no popover button and no picture address", () => {
    const out = html("See[^1] and more.\n\n[^1]: Body ![p](at://did:plc:abc/p)");
    expect(out).not.toContain("<button");
    expect(out).not.toContain("at://");
    expect(out).toContain("See[^1] and more.");
    expect(out).toContain("[^1]: Body p");
  });

  test("a fence names its language as text, and a hostile name stays text", () => {
    expect(html("```js\nconst x = 1;\n```")).toContain(">js<");
    const out = html("```<script>\nalert(1)\n```");
    expect(out).not.toContain("<script");
  });

  test("a markdown heading sits below the profile name, the page's only h1", () => {
    const out = html("# Shore\n\n###### Deep");
    expect(out).not.toMatch(/<h1[\s>]/);
    expect(out).toMatch(/<h2[^>]*>Shore<\/h2>/);
    expect(out).toMatch(/<h6[^>]*>Deep<\/h6>/);
  });
});
