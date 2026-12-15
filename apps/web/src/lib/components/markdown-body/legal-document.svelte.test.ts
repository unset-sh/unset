// What a legal page's Markdown renders to.
import { render, screen, within } from "@testing-library/svelte";
import { describe, expect, test } from "vitest";
import { legalDocument } from "#lib/legal/documents.ts";
import { LEGAL_DOCUMENTS } from "#lib/legal/names.ts";
import LegalDocument from "./legal-document.svelte";

const drawn = (content: string) => render(LegalDocument, { props: { content } });

describe("LegalDocument", () => {
  test("a path stays on the site, https opens with no referrer, anything else is its label", () => {
    const { container } = drawn(
      "[terms](/legal/terms), [office](https://www.priv.gc.ca/), [bad](javascript:alert(1)), [far](//evil.example)",
    );
    expect(screen.getByRole("link", { name: "terms" })).toHaveAttribute("href", "/legal/terms");
    const office = screen.getByRole("link", { name: "office" });
    expect(office).toHaveAttribute("href", "https://www.priv.gc.ca/");
    expect(office).toHaveAttribute("rel", "external noopener noreferrer");
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.querySelector('[href*="evil.example"]')).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(2);
    expect(container).toHaveTextContent("bad");
  });

  test("raw HTML stays text and a # heading sits under the page's h1", () => {
    const { container } = drawn("# Section\n\n<script>alert(1)</script>");
    expect(screen.getByRole("heading", { level: 2, name: /Section/ })).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
  });

  test("every document renders, with its table", () => {
    for (const name of LEGAL_DOCUMENTS) {
      const { container } = drawn(
        legalDocument(name, { privacyContact: "privacy@example.org", supportContact: undefined }).markdown,
      );
      expect(within(container).getAllByRole("heading", { level: 2 }).length).toBeGreaterThan(0);
    }
    const { container } = drawn(
      legalDocument("privacy", { privacyContact: undefined, supportContact: undefined }).markdown,
    );
    expect(within(container).getAllByRole("table").length).toBeGreaterThan(0);
  });

  test("the privacy notice renders its chat section", () => {
    const { container } = drawn(
      legalDocument("privacy", { privacyContact: undefined, supportContact: undefined }).markdown,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Chat" })).toBeInTheDocument();
    for (const lead of ["What our chat server stores:", "What it cannot read:", "Third parties:"])
      expect(container).toHaveTextContent(lead);
    expect(container).toHaveTextContent("Delete my message history");
  });
});
