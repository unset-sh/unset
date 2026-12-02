import { describe, expect, test } from "vitest";
import { legalDocument } from "./documents.ts";
import { isLegalDocument, LEGAL_DOCUMENTS } from "./names.ts";
import { legalHref } from "./href.ts";

const VALUES = { privacyContact: "privacy@example.org", supportContact: "https://example.org/help" };

describe("legalDocument", () => {
  test("each_document_has_a_version_and_no_hole_left", () => {
    for (const name of LEGAL_DOCUMENTS) {
      const document = legalDocument(name, VALUES);
      expect(document.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(document.markdown).not.toContain("{{");
      expect(document.markdown).not.toMatch(/^---/);
      expect(document.title.length).toBeGreaterThan(0);
    }
  });

  test("contacts_fill_the_holes_or_say_not_published", () => {
    expect(legalDocument("privacy", VALUES).markdown).toContain("privacy@example.org");
    const unset = legalDocument("privacy", { privacyContact: undefined, supportContact: undefined }).markdown;
    expect(unset).toContain("(not published yet)");
    expect(unset).not.toContain("undefined");
  });

  test("only_the_three_names_match", () => {
    expect(LEGAL_DOCUMENTS.every(isLegalDocument)).toBe(true);
    for (const name of ["", "Terms", "terms.md", "../terms", "constructor", "toString"])
      expect(isLegalDocument(name)).toBe(false);
  });
});

describe("legalHref", () => {
  test("paths_and_https_only", () => {
    expect(legalHref("/legal/privacy")).toBe("/legal/privacy");
    expect(legalHref("https://www.priv.gc.ca/en/")).toBe("https://www.priv.gc.ca/en/");
    for (const bad of [
      "//evil.example",
      "/\\evil.example",
      "http://example.org",
      "javascript:alert(1)",
      "mailto:a@b.c",
      "legal",
    ])
      expect(legalHref(bad)).toBeUndefined();
  });
});
