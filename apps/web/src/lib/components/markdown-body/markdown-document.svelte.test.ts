// What a profile's stored markdown renders to, as the public page and the owner's preview render it.
import { render, screen } from "@testing-library/svelte";
import { describe, expect, test } from "vitest";
import MarkdownDocument from "./markdown-document.svelte";

const drawn = (content: string) => render(MarkdownDocument, { props: { content } });

describe("MarkdownDocument", () => {
  test("an empty line the editor kept shows as an empty line, not as markup", () => {
    const { container } = drawn("One\n\n<br />\n\nTwo");
    expect(container).not.toHaveTextContent("&nbsp;");
    expect(container).not.toHaveTextContent("<br");
    expect(container.querySelector("br")).toBeNull();
    expect([...container.querySelectorAll("p")].map((paragraph) => paragraph.textContent)).toEqual(["One", " ", "Two"]);
  });

  test("raw HTML stays text", () => {
    const { container } = drawn("See <script>alert(1)</script> and <img src=x onerror=alert(1)> here.");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("<script>");
  });

  test("only an http(s) link is a link; a javascript: link is its label", () => {
    const { container } = drawn("[home](https://example.com/a?b=1) or [bad](javascript:alert(1)) or [path](/logout)");
    expect(screen.getByRole("link", { name: "home" })).toHaveAttribute("href", "https://example.com/a?b=1");
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.querySelector('[href="/logout"]')).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(1);
    expect(container).toHaveTextContent("bad");
    expect(container).toHaveTextContent("path");
  });

  test("a picture is its description: no <img> and no address", () => {
    const { container } = drawn(
      "![Shore](at://did:plc:abc/sh.unset.embed.image/one) and ![Web](https://example.com/a.png) and ![Ref][r]\n\n[r]: https://example.com/b.png",
    );
    expect(container).toHaveTextContent("Shore");
    expect(container).toHaveTextContent("Web");
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("at://");
    expect(container.innerHTML).not.toContain("example.com/a.png");
    expect(container.innerHTML).not.toContain("example.com/b.png");
    for (const markdown of [
      "![r]\n\n[r]: at://did:plc:abc/x",
      "![a [b]](at://did:plc:abc/x)",
      '![a](at://did:plc:abc/x "t)")',
      "![![b](at://did:plc:abc/x)](at://did:plc:abc/y)",
    ]) {
      const shown = drawn(markdown).container;
      expect(shown.innerHTML, markdown).not.toContain("at://");
      expect(shown.innerHTML, markdown).not.toContain("data-streamdown-image");
    }
  });

  test("a footnote is plain text, with no popover button and no picture address", () => {
    const { container } = drawn("See[^1] and more.\n\n[^1]: Body ![p](at://did:plc:abc/p)");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("at://");
    expect(container).toHaveTextContent("See[^1] and more.");
    expect(container).toHaveTextContent("[^1]: Body p");
  });

  test("a fence names its language as text, and a hostile name stays text", () => {
    drawn("```js\nconst x = 1;\n```");
    expect(screen.getByText("js")).toBeInTheDocument();
    const { container } = drawn("```<script>\nalert(1)\n```");
    expect(container.querySelector("script")).toBeNull();
  });

  test("a markdown heading sits below the profile name, the page's only h1", () => {
    drawn("# Shore\n\n###### Deep");
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Shore" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 6, name: "Deep" })).toBeInTheDocument();
  });
});

describe("a text that is more work to read than it is long", () => {
  test.each([">".repeat(2500), "*a **a ".repeat(2500)])(
    "is shown as it was written, without holding up the browser",
    (content) => {
      const began = performance.now();
      const { container } = drawn(content);
      expect(performance.now() - began).toBeLessThan(1000);
      expect(container.textContent.trim()).toBe(content.trim());
    },
  );

  test("is read as Markdown again once it is an ordinary one", async () => {
    const { container, rerender } = drawn(">".repeat(2500));
    expect(container.querySelector("strong")).toBeNull();
    await rerender({ content: "Hello **there**" });
    expect(container.querySelector("strong")).toHaveTextContent("there");
  });
});
