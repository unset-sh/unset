import { describe, expect, test } from "vitest";
import {
  altError,
  type ArticleContent,
  articleErrors,
  articleFields,
  articleOf,
  buttonErrors,
  buttonFields,
  buttonOf,
  type CodeContent,
  codeErrors,
  codeFields,
  codeOf,
  type ContactContent,
  contentOf,
  draftUse,
  itemField,
  isPlainAddress,
  isWebAddress,
  linkErrors,
  linkFields,
  linkOf,
  type LinksContent,
  movedItem,
  parseContent,
  projectErrors,
  projectFields,
  projectOf,
  publishedDrafts,
  type PicturesContent,
  type ProjectsContent,
  sameContent,
  skillError,
  type SkillsContent,
  withinLimit,
  withAlt,
  withCrop,
  withItem,
  withPicturesShow,
  withProjectsShow,
  withPublished,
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
    // The read: kind, title, show, items (apps/api src/shared/records/card-kinds.ts).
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
    expect(withItem(["a", "b"], 1, "x")).toEqual(["a", "x"]);
    expect(withItem(["a", "b"], 2, "x")).toEqual(["a", "b", "x"]);
  });
});

describe("itemField", () => {
  test("reads the item and field a refusal names", () => {
    expect(itemField("items/3/uri")).toEqual({ index: 3, key: "uri" });
    expect(itemField("buttons/0/address")).toEqual({ index: 0, key: "address" });
    expect(itemField("items/12")).toEqual({ index: 12, key: undefined });
    expect(itemField("images/99")).toEqual({ index: 99, key: undefined });
    expect(itemField("images/4/alt")).toEqual({ index: 4, key: "alt" });
    expect(itemField("images/4/crop/x")).toEqual({ index: 4, key: "crop" });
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
    expect(linkErrors({ uri: "example.com/mara", label: "", icon: "automatic" })).toEqual({});
    expect(linkOf({ uri: "example.com/mara", label: "", icon: "automatic" }).uri).toBe("https://example.com/mara");
    expect(linkOf({ uri: "localhost:3000", label: "", icon: "automatic" }).uri).toBe("https://localhost:3000");
    expect(linkErrors({ uri: " ", label: "", icon: "automatic" }).uri).toBe("Enter the address the link opens.");
    expect(linkErrors({ uri: "mailto:ada@example.com", label: "", icon: "automatic" }).uri).toMatch(/Contact card/);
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

  test("reads a card's self-labels on the kinds with pictures, and refuses unknown or repeated ones", () => {
    const labelled = { kind: "pictures", images: [], labels: ["nudity", "porn"] };
    expect(parseContent(JSON.stringify(labelled))).toEqual(labelled);
    expect(parseContent(JSON.stringify({ ...labelled, labels: ["spoiler"] }))).toBeNull();
    expect(parseContent(JSON.stringify({ ...labelled, labels: ["porn", "porn"] }))).toBeNull();
    expect(parseContent(JSON.stringify({ ...links, labels: ["porn"] }))).toBeNull();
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

const skills: SkillsContent = { kind: "skills", items: ["Svelte", "Typography"] };

const picture = {
  image: { uri: "at://did:plc:example/sh.unset.image/a", cid: "bafy-a" },
  alt: "A bridge at dusk",
  crop: { aspect: "2:1", x: 0, y: 10, width: 1600, height: 900 },
} as const;

const projects = {
  kind: "projects",
  title: "Work",
  items: [
    { title: "Bridge", tag: "2026", description: "A footbridge.", uri: "https://example.com/bridge", image: picture },
    { title: "Tower" },
  ],
} satisfies ProjectsContent;

const code: CodeContent = { kind: "code", fileName: "headline.css", language: "css", text: "h1 {\n  margin: 0;\n}\n" };

describe("a skills card's content", () => {
  test("is its body without the surface, and parses back", () => {
    expect(contentOf({ ...skills, surface: "outlined" })).toEqual(skills);
    expect(parseContent(JSON.stringify(skills))).toEqual(skills);
    expect(parseContent(JSON.stringify({ kind: "skills", items: [] }))).toEqual({ kind: "skills", items: [] });
  });

  test("refuses what the API would refuse as a whole", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(bad({ kind: "skills" })).toBeNull();
    expect(bad({ ...skills, title: "Skills" })).toBeNull();
    expect(bad({ kind: "skills", items: [3] })).toBeNull();
    expect(bad({ kind: "skills", items: ["x".repeat(401)] })).toBeNull();
    expect(bad({ kind: "skills", items: Array.from({ length: 31 }, () => "x") })).toBeNull();
  });

  test("a skill needs words, within the lexicon's 40 characters", () => {
    expect(skillError("  ")).toBe("Enter the skill.");
    expect(skillError("x".repeat(41))).toBe("Use at most 40 characters.");
    expect(skillError(" Rust ")).toBeUndefined();
  });
});

describe("a projects card's content", () => {
  test("is its body without the surface, a project's picture included, and parses back", () => {
    expect(contentOf({ ...projects, surface: "plain" })).toEqual(projects);
    expect(parseContent(JSON.stringify(projects))).toEqual(projects);
  });

  test("shows with descriptions or titles only, in the read's key order", () => {
    const titles = withProjectsShow(projects, "titles");
    expect(Object.keys(titles)).toEqual(["kind", "title", "show", "items"]);
    expect(sameContent(titles, { kind: "projects", title: "Work", show: "titles", items: projects.items })).toBe(true);
    expect(Object.keys(withProjectsShow({ kind: "projects", items: [] }, "full"))).toEqual(["kind", "show", "items"]);
  });

  test("refuses what the API would refuse as a whole, and an address the editor never makes", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    const item = (extra: object) => bad({ kind: "projects", items: [{ title: "A", ...extra }] });
    expect(bad({ ...projects, show: "grid" })).toBeNull();
    expect(bad({ kind: "projects", items: Array.from({ length: 16 }, () => ({ title: "A" })) })).toBeNull();
    expect(bad({ kind: "projects", items: [{}] })).toBeNull();
    expect(item({ title: "x".repeat(1201) })).toBeNull();
    expect(item({ tag: "x".repeat(401) })).toBeNull();
    expect(item({ description: "x".repeat(3001) })).toBeNull();
    expect(item({ uri: "" })).toBeNull();
    expect(item({ uri: "ftp://example.com/" })).toBeNull();
    expect(item({ year: "2026" })).toBeNull();
    expect(item({ image: { alt: "No record" } })).toBeNull();
    expect(item({ image: { ...picture, extra: true } })).toBeNull();
    expect(item({ image: { ...picture, image: { uri: "", cid: "bafy" } } })).toBeNull();
    expect(item({ image: { ...picture, crop: { ...picture.crop, aspect: "4:3" } } })).toBeNull();
    expect(item({ image: { ...picture, crop: { ...picture.crop, width: 0 } } })).toBeNull();
    expect(item({ image: { ...picture, crop: { ...picture.crop, x: 1.5 } } })).toBeNull();
    expect(item({ image: { image: picture.image, alt: "" } })).not.toBeNull();
  });

  test("a project's form starts as the project holds it", () => {
    expect(projectFields(projects.items[0])).toEqual({
      title: "Bridge",
      tag: "2026",
      description: "A footbridge.",
      uri: "https://example.com/bridge",
    });
    expect(projectFields()).toEqual({ title: "", tag: "", description: "", uri: "" });
  });

  test("a project needs a title, an http(s) address if any, and fields within the lexicon's limits", () => {
    const fields = projectFields();
    expect(projectErrors(fields)).toEqual({ title: "Enter the project's title." });
    expect(projectErrors({ ...fields, title: "A", uri: "ftp://example.com/" })).toEqual({
      uri: "Use an address that starts with https:// or http://.",
    });
    expect(
      projectErrors({ title: "x".repeat(121), tag: "x".repeat(41), description: "x".repeat(301), uri: "" }),
    ).toEqual({
      title: "Use at most 120 characters.",
      tag: "Use at most 40 characters.",
      description: "Use at most 300 characters.",
    });
    expect(projectErrors({ ...fields, title: "A", uri: `https://example.com/${"x".repeat(2000)}` })).toEqual({
      uri: "That address is too long.",
    });
  });

  test("the project the form makes keeps its picture, drops empty fields and follows the read's key order", () => {
    const was = projects.items[0];
    const made = projectOf({ title: " Bridge ", tag: "", description: " Rebuilt. ", uri: "" }, was?.image);
    expect(made).toEqual({ title: "Bridge", description: "Rebuilt.", image: picture });
    expect(Object.keys(projectOf(projectFields(was), was?.image))).toEqual([
      "title",
      "tag",
      "description",
      "uri",
      "image",
    ]);
    expect(
      sameContent(projects, { ...projects, items: [projectOf(projectFields(was), was?.image), { title: "Tower" }] }),
    ).toBe(true);
  });
});

describe("a code card's content", () => {
  test("is its body without the surface, and parses back", () => {
    expect(contentOf({ ...code, surface: "outlined" })).toEqual(code);
    expect(parseContent(JSON.stringify(code))).toEqual(code);
    expect(parseContent(JSON.stringify({ kind: "code", text: "" }))).toEqual({ kind: "code", text: "" });
  });

  test("refuses what the API would refuse as a whole", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(bad({ kind: "code" })).toBeNull();
    expect(bad({ ...code, title: "x" })).toBeNull();
    expect(bad({ ...code, fileName: "x".repeat(401) })).toBeNull();
    expect(bad({ ...code, language: "x".repeat(33) })).toBeNull();
    expect(bad({ ...code, text: "x".repeat(40_001) })).toBeNull();
  });

  test("the form keeps the code as typed, and automatic is no language", () => {
    expect(codeFields({ kind: "code", text: "x" })).toEqual({ fileName: "", language: "", text: "x" });
    expect(codeOf(codeFields(code), code)).toEqual(code);
    expect(Object.keys(codeOf(codeFields(code), code))).toEqual(["kind", "fileName", "language", "text"]);
    expect(codeOf({ fileName: " ", language: "", text: "  indented\n" }, code)).toEqual({
      kind: "code",
      text: "  indented\n",
    });
  });

  test("stored CRLF code opens as the text box gives it, and goes back unchanged unless it is edited", () => {
    const crlf: CodeContent = { kind: "code", text: "a {\r\n  b: c;\r\n}\r" };
    const fields = codeFields(crlf);
    expect(fields.text).toBe("a {\n  b: c;\n}\n");
    expect(sameContent(codeOf(fields, crlf), crlf)).toBe(true);
    expect(codeOf({ ...fields, text: "a {}\n" }, crlf).text).toBe("a {}\n");
  });

  test("the file name and the code stay within the lexicon's limits", () => {
    expect(codeErrors(codeFields(code))).toEqual({});
    expect(codeErrors({ ...codeFields(code), text: " \n " })).toEqual({ text: "Add some code, or delete the card." });
    expect(codeErrors({ fileName: "x".repeat(101), language: "", text: "👍".repeat(10_001) })).toEqual({
      fileName: "Use at most 100 characters.",
      text: "Use at most 10,000 characters.",
    });
  });
});

const article = {
  kind: "article",
  uri: "https://example.com/post",
  title: "On bridges",
  description: "Why they stand.",
  cover: picture,
  publishedAt: "2026-11-30T09:15:00Z",
} satisfies ArticleContent;

describe("an article card's content", () => {
  test("is its body without the surface, its cover included, and parses back", () => {
    expect(contentOf({ ...article, surface: "filled" })).toEqual(article);
    expect(parseContent(JSON.stringify(article))).toEqual(article);
  });

  test("refuses what the API would refuse as a whole, and an address the editor never makes", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(bad({ kind: "article", title: "A" })).toBeNull();
    expect(bad({ ...article, uri: "ftp://example.com/" })).toBeNull();
    expect(bad({ ...article, title: "x".repeat(2001) })).toBeNull();
    expect(bad({ ...article, description: "x".repeat(3001) })).toBeNull();
    expect(bad({ ...article, publishedAt: "" })).toBeNull();
    expect(bad({ ...article, cover: { alt: "" } })).toBeNull();
    expect(bad({ ...article, site: "example.com" })).toBeNull();
  });

  test("the form starts as the article holds it, its date as a day", () => {
    expect(articleFields(article)).toEqual({
      uri: "https://example.com/post",
      title: "On bridges",
      description: "Why they stand.",
      published: "2026-11-30",
    });
    expect(
      articleFields({ kind: "article", uri: "https://a.example/", title: "A", publishedAt: "soon" }).published,
    ).toBe("");
  });

  test("an article needs an http(s) address and a title, and a real day if any", () => {
    const fields = articleFields(article);
    expect(articleErrors(fields)).toEqual({});
    expect(articleErrors({ uri: "", title: " ", description: "", published: "" })).toEqual({
      uri: "Enter the article's address.",
      title: "Enter the article's title.",
    });
    expect(articleErrors({ ...fields, uri: "mailto:a@example.com" }).uri).toBe(
      "Use an address that starts with https:// or http://.",
    );
    expect(articleErrors({ ...fields, published: "2026-02-30" }).published).toBe(
      "Enter the day it came out, or leave it empty.",
    );
    expect(articleErrors({ ...fields, title: "x".repeat(201), description: "x".repeat(301) })).toEqual({
      title: "Use at most 200 characters.",
      description: "Use at most 300 characters.",
    });
  });

  test("the article the form makes keeps the card's labels, last", () => {
    const labelled = { ...article, labels: ["nudity", "porn"] } satisfies ArticleContent;
    expect(articleOf(articleFields(labelled), labelled, labelled.cover)).toEqual(labelled);
    expect(Object.keys(articleOf(articleFields(labelled), labelled, labelled.cover)).at(-1)).toBe("labels");
  });

  test("the article the form makes keeps its cover, and its stored time while its day stays", () => {
    expect(articleOf(articleFields(article), article, article.cover)).toEqual(article);
    expect(Object.keys(articleOf(articleFields(article), article, article.cover))).toEqual([
      "kind",
      "uri",
      "title",
      "description",
      "cover",
      "publishedAt",
    ]);
    const moved = articleOf(
      { ...articleFields(article), published: "2026-12-01", description: " " },
      article,
      article.cover,
    );
    expect(moved).toEqual({ ...article, description: undefined, publishedAt: "2026-12-01T00:00:00.000Z" });
    expect("description" in moved).toBe(false);
    expect("publishedAt" in articleOf({ ...articleFields(article), published: "" }, article, article.cover)).toBe(
      false,
    );
  });
});

const second = { image: { uri: "at://did:plc:example/sh.unset.image/b", cid: "bafy-b" }, alt: "" } as const;
const pictures = { kind: "pictures", images: [picture, second], show: "mosaic" } satisfies PicturesContent;

describe("a pictures card's content", () => {
  test("is its body without the surface, every image use whole, and parses back", () => {
    expect(contentOf({ ...pictures, surface: "outlined" })).toEqual(pictures);
    expect(parseContent(JSON.stringify(pictures))).toEqual(pictures);
    expect(parseContent(JSON.stringify({ kind: "pictures", images: [] }))).toEqual({ kind: "pictures", images: [] });
  });

  test("refuses what the API would refuse as a whole, and leaves a repeated picture to the API to name", () => {
    const bad = (value: unknown) => parseContent(JSON.stringify(value));
    expect(bad({ kind: "pictures" })).toBeNull();
    expect(bad({ ...pictures, show: "grid" })).toBeNull();
    expect(bad({ ...pictures, title: "Trip" })).toBeNull();
    expect(bad({ kind: "pictures", images: [{ alt: "No record" }] })).toBeNull();
    expect(bad({ kind: "pictures", images: [{ ...second, alt: "x".repeat(6001) }] })).toBeNull();
    expect(bad({ kind: "pictures", images: Array.from({ length: 101 }, () => second) })).toBeNull();
    expect(bad({ kind: "pictures", images: [second, second] })).not.toBeNull();
  });

  test("a description changes only the alt text, and keeps the image use's record, crop and key order", () => {
    expect(withAlt(picture, " A bridge at night ")).toEqual({ ...picture, alt: "A bridge at night" });
    expect(Object.keys(withAlt(picture, "x"))).toEqual(["image", "alt", "crop"]);
    expect(withAlt(second, "x")).toEqual({ image: second.image, alt: "x" });
    const edited = { ...pictures, images: [withAlt(picture, picture.alt), withAlt(second, "")] };
    expect(sameContent(edited, pictures)).toBe(true);
  });

  test("a crop replaces or drops the window and keeps the record, alt text and key order", () => {
    const square = { aspect: "1:1", x: 0, y: 0, width: 5625, height: 10000 } as const;
    expect(Object.keys(withCrop(second, square))).toEqual(["image", "alt", "crop"]);
    expect(withCrop(picture, undefined)).toEqual({ image: picture.image, alt: picture.alt });
    expect(withCrop({ draft: "d", alt: "x" }, square)).toEqual({ draft: "d", alt: "x", crop: square });
  });

  test("shows as one, a carousel or a mosaic, in the read's key order", () => {
    expect(Object.keys(withPicturesShow(pictures, "one"))).toEqual(["kind", "images", "show"]);
    expect(withPicturesShow(pictures, "one").images).toBe(pictures.images);
  });

  test("a description stays within the lexicon's 2,000 characters, and may be empty", () => {
    expect(altError("")).toBeUndefined();
    expect(altError("x".repeat(2001))).toBe("Use at most 2000 characters.");
  });
});

describe("a picture added as a draft", () => {
  const DRAFT = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";
  const bad = (value: unknown) => parseContent(JSON.stringify(value));

  test("parses wherever an image use may be: a picture, a project's picture and an article's cover", () => {
    const withDraft = { kind: "pictures", images: [second, { draft: DRAFT, alt: "Dunes" }] };
    expect(bad(withDraft)).toEqual(withDraft);
    const cropped = { kind: "pictures", images: [{ draft: DRAFT, alt: "", crop: picture.crop }] };
    expect(bad(cropped)).toEqual(cropped);
    const project = { kind: "projects", items: [{ title: "Bridge", image: { draft: DRAFT, alt: "Steel" } }] };
    expect(bad(project)).toEqual(project);
    const cover = { kind: "article", uri: "https://a.example/post", title: "On bridges", cover: draftUse(DRAFT) };
    expect(bad(cover)).toEqual(cover);
  });

  test("refuses a draft that is not a UUID, or one that also names a library image", () => {
    expect(bad({ kind: "pictures", images: [{ draft: "not-a-uuid", alt: "" }] })).toBeNull();
    expect(bad({ kind: "pictures", images: [{ draft: DRAFT, image: second.image, alt: "" }] })).toBeNull();
    expect(bad({ kind: "pictures", images: [{ draft: DRAFT }] })).toBeNull();
    expect(bad({ kind: "pictures", images: [{ draft: DRAFT, alt: "", url: "blob:x" }] })).toBeNull();
  });

  test("a description keeps the draft, its crop and the key order", () => {
    expect(withAlt({ draft: DRAFT, alt: "", crop: picture.crop }, " Dunes ")).toEqual({
      draft: DRAFT,
      alt: "Dunes",
      crop: picture.crop,
    });
    expect(Object.keys(withAlt({ draft: DRAFT, alt: "", crop: picture.crop }, "x"))).toEqual(["draft", "alt", "crop"]);
  });

  test("becomes the library image at its place once a save wrote it, with the description it has now", () => {
    const sent: PicturesContent = { kind: "pictures", images: [second, { draft: DRAFT, alt: "Dunes" }] };
    const image = { uri: "at://did:plc:example/sh.unset.image/c", cid: "bafy-c" };
    const read: PicturesContent = { kind: "pictures", images: [second, { image, alt: "Dunes" }] };
    const published = publishedDrafts(sent, read);
    expect([...published]).toEqual([[DRAFT, image]]);
    expect(withPublished(sent, published)).toEqual(read);
    const redescribed: PicturesContent = { kind: "pictures", images: [second, { draft: DRAFT, alt: "Low dunes" }] };
    expect(withPublished(redescribed, published)).toEqual({ ...read, images: [second, { image, alt: "Low dunes" }] });
    // Another description, a list of another length or another kind: not the save's writing, so nothing is taken.
    expect(publishedDrafts(sent, { ...read, images: [second, { image, alt: "Else" }] }).size).toBe(0);
    expect(publishedDrafts(sent, { ...read, images: [second] }).size).toBe(0);
    expect(publishedDrafts(sent, null).size).toBe(0);
  });
});
