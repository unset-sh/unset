import { describe, expect, test } from "vitest";
import { renderPublicMarkdown } from "./markdown-html.ts";

describe("renderPublicMarkdown", () => {
  test("renders emphasis and drops a markdown title down one heading", () => {
    expect(renderPublicMarkdown("# Shore\n\nA **day** on the coast.")).toBe(
      '<h2 class="text-base font-medium">Shore</h2><p>A <strong>day</strong> on the coast.</p>',
    );
  });

  test("escapes raw HTML and keeps only http(s) links", () => {
    const html = renderPublicMarkdown(
      "See <script>alert(1)</script> and [home](https://example.com/a?b=1) or [bad](javascript:alert(1)).",
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a href="https://example.com/a?b=1">home</a>');
    expect(html).not.toContain("javascript:");
    expect(html).toContain("bad");
  });

  test("a picture is its alt text, not an image address", () => {
    const html = renderPublicMarkdown("![Shore](at://did:plc:abc/sh.unset.embed.image/one)");
    expect(html).toContain("Shore");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("at://");
  });

  test("a fenced block keeps its language only when the name is plain", () => {
    expect(renderPublicMarkdown("```js\nconst x = 1;\n```")).toContain('class="language-js"');
    expect(renderPublicMarkdown("```<script>\nalert(1)\n```")).not.toContain("<script>");
  });
});
