import { describe, expect, test } from "vitest";
import {
  contentOf,
  itemField,
  isWebAddress,
  linkErrors,
  linkFields,
  linkOf,
  type LinksContent,
  movedItem,
  parseContent,
  sameContent,
  withinLimit,
  withItem,
  withoutItem,
} from "./content.ts";

const links: LinksContent = {
  kind: "links",
  title: "Elsewhere",
  items: [{ uri: "https://example.com/", label: "Site" }, { uri: "https://bsky.app/profile/a" }],
};

describe("withinLimit", () => {
  test("counts graphemes and UTF-8 bytes", () => {
    expect(withinLimit("abc", { bytes: 3, graphemes: 3 })).toBe(true);
    expect(withinLimit("abcd", { bytes: 10, graphemes: 3 })).toBe(false);
    // One grapheme, four bytes.
    expect(withinLimit("👍", { bytes: 3, graphemes: 1 })).toBe(false);
    expect(withinLimit("👍", { bytes: 4, graphemes: 1 })).toBe(true);
    // A family emoji is one grapheme of several code points.
    expect(withinLimit("👨‍👩‍👧", { bytes: 100, graphemes: 1 })).toBe(true);
  });
});

describe("contentOf and sameContent", () => {
  test("a links card's content is its body without the surface", () => {
    expect(contentOf({ ...links, surface: "plain" })).toEqual(links);
    expect(contentOf({ kind: "text", text: "Hi" })).toBeNull();
    expect(contentOf({ kind: "unknown" })).toBeNull();
  });

  test("compares by what the content holds, not the order of its keys", () => {
    const reordered: LinksContent = {
      items: [{ label: "Site", uri: "https://example.com/" }, { uri: "https://bsky.app/profile/a" }],
      title: "Elsewhere",
      kind: "links",
    };
    expect(sameContent(links, reordered)).toBe(true);
    expect(sameContent(links, { ...links, title: "Other" })).toBe(false);
    expect(sameContent(links, { ...links, items: [...links.items].reverse() })).toBe(false);
  });
});

describe("list changes", () => {
  test("moves an entry, and refuses a move that goes nowhere", () => {
    expect(movedItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(movedItem(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
    expect(movedItem(["a", "b"], 0, 0)).toBeNull();
    expect(movedItem(["a", "b"], 1, 2)).toBeNull();
    expect(movedItem(["a", "b"], -1, 0)).toBeNull();
  });

  test("removes, replaces and appends", () => {
    expect(withoutItem(["a", "b", "c"], 1)).toEqual(["a", "c"]);
    expect(withItem(["a", "b"], 1, "x")).toEqual(["a", "x"]);
    expect(withItem(["a", "b"], 2, "x")).toEqual(["a", "b", "x"]);
  });
});

describe("itemField", () => {
  test("reads the item and field a refusal names", () => {
    expect(itemField("items/3/uri")).toEqual({ index: 3, key: "uri" });
    expect(itemField("buttons/0/address")).toEqual({ index: 0, key: "address" });
    expect(itemField("items/12")).toEqual({ index: 12, key: undefined });
    expect(itemField("title")).toBeUndefined();
    expect(itemField("items")).toBeUndefined();
    expect(itemField(undefined)).toBeUndefined();
  });
});

describe("a link's form", () => {
  test("opens with the link's fields, or empty with an automatic icon", () => {
    expect(linkFields({ uri: "https://a.example/", label: "A", icon: "github" })).toEqual({
      uri: "https://a.example/",
      label: "A",
      icon: "github",
    });
    expect(linkFields()).toEqual({ uri: "", label: "", icon: "automatic" });
  });

  test("takes only http and https addresses within the limits", () => {
    expect(isWebAddress("https://a.example/")).toBe(true);
    expect(isWebAddress("mailto:a@example.com")).toBe(false);
    expect(isWebAddress("javascript:alert(1)")).toBe(false);
    expect(linkErrors({ uri: "https://a.example/", label: "", icon: "automatic" })).toEqual({});
    expect(linkErrors({ uri: " ", label: "", icon: "automatic" }).uri).toBe("Enter the address the link opens.");
    expect(linkErrors({ uri: "mailto:a@example.com", label: "", icon: "automatic" }).uri).toMatch(/https:\/\//);
    expect(linkErrors({ uri: `https://a.example/${"x".repeat(2000)}`, label: "", icon: "automatic" }).uri).toBe(
      "That address is too long.",
    );
    expect(linkErrors({ uri: "https://a.example/", label: "x".repeat(101), icon: "automatic" }).label).toBe(
      "Use at most 100 characters.",
    );
  });

  test("makes a link, keeping the description it does not show", () => {
    expect(
      linkOf({ uri: " https://b.example/ ", label: "  ", icon: "automatic" }, { uri: "x", description: "Kept" }),
    ).toEqual({ uri: "https://b.example/", description: "Kept" });
    expect(linkOf({ uri: "https://b.example/", label: " B ", icon: "matrix" })).toEqual({
      uri: "https://b.example/",
      label: "B",
      icon: "matrix",
    });
  });
});

describe("parseContent", () => {
  test("reads a links card's content", () => {
    expect(parseContent(JSON.stringify(links))).toEqual(links);
    expect(parseContent(JSON.stringify({ kind: "links", show: "icons", items: [] }))).toEqual({
      kind: "links",
      show: "icons",
      items: [],
    });
  });

  test("refuses what the API would refuse as a whole", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(parseContent("{")).toBeNull();
    expect(bad(null)).toBeNull();
    expect(bad({ ...links, kind: "text" })).toBeNull();
    expect(bad({ ...links, surface: "plain" })).toBeNull();
    expect(bad({ ...links, show: "grid" })).toBeNull();
    expect(bad({ ...links, title: 3 })).toBeNull();
    expect(bad({ ...links, title: "x".repeat(1001) })).toBeNull();
    expect(bad({ kind: "links" })).toBeNull();
    expect(bad({ kind: "links", items: Array.from({ length: 21 }, () => ({ uri: "https://a.example/" })) })).toBeNull();
    expect(bad({ kind: "links", items: [{ uri: "" }] })).toBeNull();
    expect(bad({ kind: "links", items: [{ uri: "https://a.example/", icon: "twitter" }] })).toBeNull();
    expect(bad({ kind: "links", items: [{ uri: "https://a.example/", extra: true }] })).toBeNull();
    expect(bad({ kind: "links", items: [{ uri: "https://a.example/", label: "x".repeat(1001) }] })).toBeNull();
  });

  test("leaves what only the lexicon refuses to the API, card by card", () => {
    // A scheme other than http(s), and graphemes over the limit within the schema's length, are answered per field.
    expect(parseContent(JSON.stringify({ kind: "links", items: [{ uri: "ftp://a.example/" }] }))).not.toBeNull();
    expect(parseContent(JSON.stringify({ kind: "links", title: "x".repeat(150), items: [] }))).not.toBeNull();
  });
});
