import { describe, expect, test } from "vitest";
import {
  buttonErrors,
  buttonFields,
  buttonOf,
  type ContactContent,
  contentOf,
  itemField,
  isPlainAddress,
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
  withShow,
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

  test("compares what the content holds", () => {
    expect(sameContent(links, { ...links, items: [...links.items] })).toBe(true);
    expect(sameContent(links, { ...links, title: "Other" })).toBe(false);
    expect(sameContent(links, { ...links, items: [...links.items].reverse() })).toBe(false);
  });
});

describe("withShow", () => {
  test("puts show where the owner's read has it, so the read after a save compares equal", () => {
    // The read: kind, title, show, items (apps/api src/domains/profile/card-kinds.ts).
    const read: LinksContent = { kind: "links", title: "Elsewhere", show: "icons", items: links.items };
    expect(JSON.stringify(withShow(links, "icons"))).toBe(JSON.stringify(read));
    expect(sameContent(withShow(links, "icons"), read)).toBe(true);
    expect(withShow({ kind: "links", items: [] }, "list")).toEqual({ kind: "links", show: "list", items: [] });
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

  test("refuses an address the editor never makes", () => {
    for (const uri of ["ftp://a.example/", "mailto:a@example.com", "javascript:alert(1)", "not a url"]) {
      expect(parseContent(JSON.stringify({ kind: "links", items: [{ uri }] })), uri).toBeNull();
    }
  });

  test("leaves the lexicon's grapheme limits to the API, card by card", () => {
    expect(parseContent(JSON.stringify({ kind: "links", title: "x".repeat(150), items: [] }))).not.toBeNull();
  });
});

const contact: ContactContent = {
  kind: "contact",
  heading: "Say hello",
  buttons: [
    { type: "email", address: "me@example.com" },
    { type: "link", uri: "https://cal.example/", preset: "book-call" },
  ],
};

describe("a contact card's content", () => {
  test("is its body without the surface, and parses back", () => {
    expect(contentOf({ ...contact, surface: "outlined" })).toEqual(contact);
    expect(parseContent(JSON.stringify(contact))).toEqual(contact);
  });

  test("refuses what the API would refuse as a whole", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(bad({ ...contact, title: "Links' field" })).toBeNull();
    expect(bad({ ...contact, heading: "x".repeat(1201) })).toBeNull();
    expect(bad({ kind: "contact" })).toBeNull();
    expect(bad({ kind: "contact", buttons: Array.from({ length: 6 }, () => contact.buttons[0]) })).toBeNull();
    expect(bad({ kind: "contact", buttons: [{ type: "phone", number: "1" }] })).toBeNull();
    expect(
      bad({ kind: "contact", buttons: [{ type: "link", uri: "https://a.example/", preset: "donate" }] }),
    ).toBeNull();
    expect(
      bad({ kind: "contact", buttons: [{ type: "link", uri: "https://a.example/", address: "a@b.co" }] }),
    ).toBeNull();
    expect(
      bad({ kind: "contact", buttons: [{ type: "email", address: "a@b.co", uri: "https://a.example/" }] }),
    ).toBeNull();
    expect(bad({ kind: "contact", buttons: [{ type: "email", address: "x".repeat(255) }] })).toBeNull();
    expect(
      bad({ kind: "contact", buttons: [{ type: "email", address: "a@b.co", label: "x".repeat(401) }] }),
    ).toBeNull();
    for (const address of ["a@b.co?cc=c@d.co", "a@b.co,c@d.co", "me", ""]) {
      expect(bad({ kind: "contact", buttons: [{ type: "email", address }] }), address).toBeNull();
    }
    for (const uri of ["mailto:a@b.co", "ftp://a.example/"]) {
      expect(bad({ kind: "contact", buttons: [{ type: "link", uri }] }), uri).toBeNull();
    }
  });
});

describe("a contact button's form", () => {
  test("opens with the button's fields, a link with no preset when new", () => {
    expect(buttonFields()).toEqual({ type: "link", uri: "", address: "", label: "", preset: "none" });
    expect(buttonFields({ type: "email", address: "me@example.com", label: "Write" })).toEqual({
      type: "email",
      uri: "",
      address: "me@example.com",
      label: "Write",
      preset: "none",
    });
    expect(buttonFields({ type: "link", uri: "https://a.example/", preset: "hire" }).preset).toBe("hire");
  });

  test("checks only the address of the type it makes", () => {
    const link = buttonFields();
    expect(buttonErrors({ ...link, uri: "https://a.example/" })).toEqual({});
    expect(buttonErrors(link).uri).toBe("Enter the address the button opens.");
    expect(buttonErrors({ ...link, uri: "mailto:me@example.com" }).uri).toMatch(/https:\/\//);
    const email = { ...link, type: "email" as const };
    expect(buttonErrors({ ...email, uri: "not checked", address: "me@example.com" })).toEqual({});
    expect(buttonErrors(email).address).toBe("Enter the email address the button writes to.");
    for (const address of ["me", "me@example", "a@b.co,c@d.co", "a@b.co?subject=x", "a b@c.co"]) {
      expect(buttonErrors({ ...email, address }).address, address).toBe(
        "Use one email address, like name@example.com.",
      );
    }
    expect(buttonErrors({ ...email, address: "a@b.co", label: "x".repeat(41) }).label).toBe(
      "Use at most 40 characters.",
    );
  });

  test("makes a button of its type, with a preset only for a link", () => {
    const fields = {
      type: "link" as const,
      uri: " https://a.example/ ",
      address: "me@example.com",
      label: "",
      preset: "hire" as const,
    };
    expect(buttonOf(fields)).toEqual({ type: "link", uri: "https://a.example/", preset: "hire" });
    expect(buttonOf({ ...fields, type: "email", label: " Write " })).toEqual({
      type: "email",
      address: "me@example.com",
      label: "Write",
    });
    expect(buttonOf({ ...fields, preset: "none", label: "Book" })).toEqual({
      type: "link",
      uri: "https://a.example/",
      label: "Book",
    });
  });

  test("a plain address is one address and nothing else", () => {
    expect(isPlainAddress("me@example.com")).toBe(true);
    expect(isPlainAddress("me@example.com?body=hi")).toBe(false);
  });
});
