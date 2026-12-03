// What a legal page's Markdown renders to on the server, through svelte/server's render() (Svelte 5.57.3).
import { render } from "svelte/server";
import { describe, expect, test } from "vitest";
import { legalDocument } from "#lib/legal/documents.ts";
import { LEGAL_DOCUMENTS } from "#lib/legal/names.ts";
import LegalDocument from "./legal-document.svelte";

const html = (content: string) => render(LegalDocument, { props: { content } }).body.replaceAll(/<!--[\s\S]*?-->/g, "");

describe("LegalDocument", () => {
  test("a path stays on the site, https opens with no referrer, anything else is its label", () => {
    const out = html(
      "[terms](/legal/terms), [office](https://www.priv.gc.ca/), [bad](javascript:alert(1)), [far](//evil.example)",
    );
    expect(out).toContain('href="/legal/terms"');
    expect(out).toMatch(/href="https:\/\/www\.priv\.gc\.ca\/"[^>]*rel="external noopener noreferrer"/);
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain('evil.example"');
    expect(out).toContain("bad");
  });

  test("raw HTML stays text and a # heading sits under the page's h1", () => {
    const out = html("# Section\n\n<script>alert(1)</script>");
    expect(out).toMatch(/<h2[^>]*>\s*Section/);
    expect(out).not.toContain("<script");
  });

  test("every document renders, with its table", () => {
    for (const name of LEGAL_DOCUMENTS) {
      const out = html(
        legalDocument(name, { privacyContact: "privacy@example.org", supportContact: undefined }).markdown,
      );
      expect(out).toContain("<h2");
    }
    expect(html(legalDocument("privacy", { privacyContact: undefined, supportContact: undefined }).markdown)).toContain(
      "<table",
    );
  });

  test("the privacy notice renders its chat section", () => {
    const out = html(legalDocument("privacy", { privacyContact: undefined, supportContact: undefined }).markdown);
    expect(out).toMatch(/<h2[^>]*>\s*Chat\s*</);
    for (const lead of ["What our chat server stores:", "What it cannot read:", "Third parties:"])
      expect(out).toContain(lead);
    expect(out).toContain("Delete my message history");
  });
});
