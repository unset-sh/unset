import { describe, expect, test } from "bun:test";
import { cardBody } from "../../shared/records/card-kinds.ts";
import { createContent, saveContent } from "./save-content.ts";

const links = {
  $type: "sh.unset.card",
  surface: "outlined",
  content: { $type: "sh.unset.card.links", items: [{ uri: "https://example.com" }] },
  createdAt: "2026-11-25T15:00:00.000Z",
};
const contact = { ...links, content: { $type: "sh.unset.card.contact", buttons: [] } };
const site = { uri: "https://example.com" };

describe("saveContent", () => {
  test("a lexicon limit names the field it refuses: graphemes, bytes and list lengths", () => {
    expect(saveContent(links, { kind: "links", title: "x".repeat(101), items: [] })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "title",
    });
    // 100 graphemes in 600 code units, which the route's schema takes, but 1100 UTF-8 bytes: over the label's 1000.
    const label = `e${"\u0301".repeat(5)}`.repeat(100);
    expect(saveContent(links, { kind: "links", items: [site, { uri: site.uri, label }] })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "items/1/label",
    });
    expect(saveContent(links, { kind: "links", items: Array.from({ length: 21 }, () => site) })).toEqual({
      ok: false,
      code: "list_too_long",
      field: "items",
    });
    expect(
      saveContent(contact, { kind: "contact", buttons: [{ type: "link", uri: site.uri, label: "y".repeat(41) }] }),
    ).toEqual({ ok: false, code: "text_too_long", field: "buttons/0/label" });
  });

  test("strips bidirectional controls and zero width characters from every string", () => {
    const saved = saveContent(links, {
      kind: "links",
      title: "A\u202Eb",
      items: [{ uri: site.uri, label: "x\u200By\uFEFF" }],
    });
    expect(saved.ok && saved.record.content).toMatchObject({ title: "Ab", items: [{ label: "xy" }] });
  });

  test("a link that is not http or https is refused by its place, the address unparsed too", () => {
    for (const uri of ["javascript:alert(1)", "data:text/html,hi", "mailto:ada@example.com", "not an address"]) {
      expect(saveContent(links, { kind: "links", items: [site, { uri }] }), uri).toEqual({
        ok: false,
        code: "uri_scheme",
        field: "items/1/uri",
      });
      expect(saveContent(contact, { kind: "contact", buttons: [{ type: "link", uri }] }), uri).toEqual({
        ok: false,
        code: "uri_scheme",
        field: "buttons/0/uri",
      });
    }
  });

  test("an email that is not one plain address is refused, the way web's reader refuses a mailto link", () => {
    // The cases of web's mailtoHref tests (apps/web/src/lib/components/cards/bodies.test.ts), and an empty one.
    for (const address of [
      "ada@example.com?subject=hi",
      "ada@example.com,eve@example.com",
      "ada@example.com&body=x",
      "ada example@example.com",
      "ada@@example.com",
      "ada",
      "javascript:alert(1)//@example.com",
      "ada@example",
      "",
    ]) {
      expect(saveContent(contact, { kind: "contact", buttons: [{ type: "email", address }] }), address).toEqual({
        ok: false,
        code: "email_invalid",
        field: "buttons/0/address",
      });
    }
    expect(saveContent(contact, { kind: "contact", buttons: [{ type: "email", address: "ada@example.com" }] }).ok).toBe(
      true,
    );
  });

  test("buttons of a kind this version does not know are kept after the written ones, counted toward the limit", () => {
    const future = { $type: "com.example.contact#call", number: "+1 555 0100" };
    const stored = {
      ...contact,
      content: {
        $type: "sh.unset.card.contact",
        buttons: [
          { $type: "sh.unset.card.contact#email", address: "old@example.com" },
          future,
          { ...future, number: "2" },
        ],
      },
    };
    expect(
      saveContent(stored, { kind: "contact", buttons: [{ type: "link", uri: "https://cal.example/ada" }] }),
    ).toEqual({
      ok: true,
      changed: true,
      record: {
        ...stored,
        content: {
          $type: "sh.unset.card.contact",
          buttons: [
            { $type: "sh.unset.card.contact#link", uri: "https://cal.example/ada" },
            future,
            { ...future, number: "2" },
          ],
        },
      },
    });
    const four = Array.from({ length: 4 }, () => ({ type: "email" as const, address: "ada@example.com" }));
    expect(saveContent(stored, { kind: "contact", buttons: four })).toEqual({
      ok: false,
      code: "list_too_long",
      field: "buttons",
    });
  });

  test("content sent back as it was read writes nothing, though the stored record has more than the read shows", () => {
    const stored = {
      ...links,
      content: {
        $type: "sh.unset.card.links",
        title: "Elsewhere",
        items: [
          { $type: "sh.unset.card.links#link", uri: "https://example.com", label: "Site", note: "extra" },
          { uri: "javascript:alert(1)" },
        ],
      },
    };
    const read = { kind: "links" as const, title: "Elsewhere", items: [{ uri: "https://example.com", label: "Site" }] };
    expect(saveContent(stored, read)).toEqual({ ok: true, record: stored, changed: false });
    const withButtons = {
      ...contact,
      content: {
        $type: "sh.unset.card.contact",
        heading: "Hi",
        buttons: [
          { $type: "com.example.contact#call", number: "1" },
          { $type: "sh.unset.card.contact#link", uri: "javascript:alert(1)" },
          { $type: "sh.unset.card.contact#email", address: "ada@example.com" },
        ],
      },
    };
    expect(
      saveContent(withButtons, {
        kind: "contact",
        heading: "Hi",
        buttons: [{ type: "email", address: "ada@example.com" }],
      }),
    ).toEqual({ ok: true, record: withButtons, changed: false });
    // A change drops the link the read left out, and keeps the unknown button.
    expect(saveContent(withButtons, { kind: "contact", heading: "Hello", buttons: [] })).toEqual({
      ok: true,
      changed: true,
      record: {
        ...withButtons,
        content: {
          $type: "sh.unset.card.contact",
          heading: "Hello",
          buttons: [{ $type: "com.example.contact#call", number: "1" }],
        },
      },
    });
  });

  test("a show, icon or preset value this version does not know is replaced by the save", () => {
    const stored = {
      ...links,
      content: { $type: "sh.unset.card.links", show: "grid", items: [{ uri: "https://example.com", icon: "myspace" }] },
    };
    expect(saveContent(stored, { kind: "links", items: [{ uri: "https://example.com", icon: "github" }] })).toEqual({
      ok: true,
      changed: true,
      record: {
        ...stored,
        content: { $type: "sh.unset.card.links", items: [{ uri: "https://example.com", icon: "github" }] },
      },
    });
  });

  test("another app's fields on an item, button or image survive an edit; a removed item takes them with it", () => {
    const stored = {
      ...links,
      content: {
        $type: "sh.unset.card.links",
        items: [
          { uri: "https://a.example", label: "A", "com.example.clicks": 4 },
          { uri: "https://b.example", label: "B", "com.example.clicks": 9 },
        ],
      },
    };
    const saved = saveContent(stored, { kind: "links", items: [{ uri: "https://b.example", label: "Bee" }] });
    expect(saved.ok && saved.record.content).toEqual({
      $type: "sh.unset.card.links",
      items: [{ uri: "https://b.example", label: "Bee", "com.example.clicks": 9 }],
    });
  });

  test("content of another kind, or a stored value that is not a card, is kind_mismatch", () => {
    expect(saveContent(contact, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent(null, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent({ ...links, content: [] }, { kind: "links", items: [] })).toEqual({
      ok: false,
      code: "kind_mismatch",
    });
  });

  test("a stored record that breaks the lexicon elsewhere keeps that field, and only the content is judged", () => {
    expect(saveContent({ ...links, createdAt: "yesterday" }, { kind: "links", items: [site] })).toMatchObject({
      ok: true,
      record: { createdAt: "yesterday" },
    });
  });
});

describe("saveContent for code, skills, projects, articles and pictures", () => {
  const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
  const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
  const cardOf = (content: Record<string, unknown>) => ({
    $type: "sh.unset.card",
    surface: "plain",
    content,
    createdAt: "2026-11-25T15:00:00.000Z",
  });
  const use = (rkey: string, alt = "A shoreline") => ({
    image: { uri: `at://${DID}/sh.unset.embed.image/${rkey}`, cid: CID },
    alt,
  });
  const crop = { aspect: "1:1" as const, x: 0, y: 0, width: 5000, height: 5000 };

  test("code: the text, file name and language are written, and a field the body leaves out is removed", () => {
    const stored = cardOf({ $type: "sh.unset.card.code", fileName: "a.ts", language: "ts", text: "let a = 1" });
    expect(saveContent(stored, { kind: "code", language: "rust", text: "let a = 2;" })).toEqual({
      ok: true,
      changed: true,
      record: { ...stored, content: { $type: "sh.unset.card.code", language: "rust", text: "let a = 2;" } },
    });
    expect(saveContent(stored, { kind: "code", fileName: "a.ts", language: "ts", text: "let a = 1" })).toEqual({
      ok: true,
      changed: false,
      record: stored,
    });
    expect(saveContent(stored, { kind: "code", fileName: "x".repeat(101), text: "" })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "fileName",
    });
    expect(saveContent(stored, { kind: "code", text: "x".repeat(10_001) })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "text",
    });
  });

  test("skills: the list is written, and a skill over the lexicon's graphemes is named by its place", () => {
    const stored = cardOf({ $type: "sh.unset.card.skills", items: ["Rust"] });
    expect(saveContent(stored, { kind: "skills", items: ["Rust", "Svelte"] })).toEqual({
      ok: true,
      changed: true,
      record: { ...stored, content: { $type: "sh.unset.card.skills", items: ["Rust", "Svelte"] } },
    });
    expect(saveContent(stored, { kind: "skills", items: ["Rust", "x".repeat(41)] })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "items/1",
    });
    expect(saveContent(stored, { kind: "skills", items: Array.from({ length: 31 }, () => "Rust") })).toEqual({
      ok: false,
      code: "list_too_long",
      field: "items",
    });
  });

  test("projects: an item keeps an image already on the card, with a new alt and crop; a new one is refused", () => {
    const stored = cardOf({
      $type: "sh.unset.card.projects",
      title: "Work",
      items: [
        { title: "Shore", image: use("3jzfcijpj2z2i") },
        { title: "Harbour", uri: "https://example.com" },
      ],
    });
    // The image moves to another item, with another alt text and a crop.
    const moved = { ...use("3jzfcijpj2z2i", "The shore at dawn"), crop };
    expect(
      saveContent(stored, {
        kind: "projects",
        show: "titles",
        items: [
          { title: "Harbour", image: moved },
          { title: "Shore", tag: "2026" },
        ],
      }),
    ).toEqual({
      ok: true,
      changed: true,
      record: {
        ...stored,
        content: {
          $type: "sh.unset.card.projects",
          show: "titles",
          items: [
            { title: "Harbour", image: moved },
            { title: "Shore", tag: "2026" },
          ],
        },
      },
    });
    expect(
      saveContent(stored, {
        kind: "projects",
        items: [{ title: "Shore" }, { title: "New", image: use("3jzfcijpj2z2z") }],
      }),
    ).toEqual({ ok: false, code: "image_new", field: "items/1/image" });
    // The same image record at another CID is another image.
    expect(
      saveContent(stored, {
        kind: "projects",
        items: [
          {
            title: "Shore",
            image: { ...use("3jzfcijpj2z2i"), image: { ...use("3jzfcijpj2z2i").image, cid: "bafyother" } },
          },
        ],
      }),
    ).toEqual({ ok: false, code: "image_new", field: "items/0/image" });
    expect(saveContent(stored, { kind: "projects", items: [{ title: "Shore", uri: "ftp://example.com" }] })).toEqual({
      ok: false,
      code: "uri_scheme",
      field: "items/0/uri",
    });
    expect(
      saveContent(stored, {
        kind: "projects",
        items: [{ title: "Shore", image: use("3jzfcijpj2z2i", "x".repeat(2001)) }],
      }),
    ).toEqual({ ok: false, code: "text_too_long", field: "items/0/image/alt" });
  });

  test("embed: the address and title are written, and only a web address is taken", () => {
    const stored = cardOf({ $type: "sh.unset.card.embed", uri: "https://youtu.be/dQw4w9WgXcQ", title: "A song" });
    const read = { kind: "embed" as const, uri: "https://youtu.be/dQw4w9WgXcQ", title: "A song" };
    expect(saveContent(stored, read)).toEqual({ ok: true, changed: false, record: stored });
    expect(saveContent(stored, { kind: "embed", uri: "https://vimeo.com/76979871" })).toEqual({
      ok: true,
      changed: true,
      record: { ...stored, content: { $type: "sh.unset.card.embed", uri: "https://vimeo.com/76979871" } },
    });
    expect(saveContent(stored, { ...read, uri: "javascript:alert(1)" })).toEqual({
      ok: false,
      code: "uri_scheme",
      field: "uri",
    });
    expect(saveContent(stored, { ...read, title: "x".repeat(201) })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "title",
    });
  });

  test("article: the cover is kept or removed, never replaced, and the address and date are checked", () => {
    const stored = cardOf({
      $type: "sh.unset.card.article",
      uri: "https://example.com/shore",
      title: "Shore",
      cover: use("3jzfcijpj2z2i"),
      publishedAt: "2026-11-20T09:00:00.000Z",
    });
    const read = {
      kind: "article" as const,
      uri: "https://example.com/shore",
      title: "Shore",
      cover: use("3jzfcijpj2z2i"),
      publishedAt: "2026-11-20T09:00:00.000Z",
    };
    expect(saveContent(stored, read)).toEqual({ ok: true, changed: false, record: stored });
    expect(saveContent(stored, { kind: "article", uri: read.uri, title: "The shore", description: "A walk" })).toEqual({
      ok: true,
      changed: true,
      record: {
        ...stored,
        content: { $type: "sh.unset.card.article", uri: read.uri, title: "The shore", description: "A walk" },
      },
    });
    expect(saveContent(stored, { ...read, cover: { ...use("3jzfcijpj2z2i", "New alt"), crop } }).ok).toBe(true);
    expect(saveContent(stored, { ...read, cover: use("3jzfcijpj2z2z") })).toEqual({
      ok: false,
      code: "image_new",
      field: "cover",
    });
    expect(saveContent(stored, { ...read, uri: "javascript:alert(1)" })).toEqual({
      ok: false,
      code: "uri_scheme",
      field: "uri",
    });
    expect(saveContent(stored, { ...read, publishedAt: "last tuesday" })).toEqual({
      ok: false,
      code: "content_invalid",
      field: "publishedAt",
    });
    expect(saveContent(stored, { ...read, title: "x".repeat(201) })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "title",
    });
  });

  test("a picture's and a project picture's unknown fields survive a new alt text", () => {
    const tagged = { ...use("3jzfcijpj2z2i"), "com.example.focus": "face" };
    const pictures = cardOf({ $type: "sh.unset.card.pictures", images: [tagged] });
    const saved = saveContent(pictures, { kind: "pictures", images: [use("3jzfcijpj2z2i", "Rocks")] });
    expect(saved.ok && saved.record.content).toEqual({
      $type: "sh.unset.card.pictures",
      images: [{ ...tagged, alt: "Rocks" }],
    });
    const projects = cardOf({
      $type: "sh.unset.card.projects",
      items: [{ title: "Boat", image: tagged, "com.example.year": 2026 }],
    });
    const edited = saveContent(projects, {
      kind: "projects",
      items: [{ title: "Boat", tag: "Wood", image: use("3jzfcijpj2z2i") }],
    });
    expect(edited.ok && edited.record.content).toEqual({
      $type: "sh.unset.card.projects",
      items: [{ title: "Boat", tag: "Wood", image: tagged, "com.example.year": 2026 }],
    });
  });

  test("labels: a save writes the card's labels, sending them back unchanged writes nothing, and none removes them", () => {
    const stored = cardOf({ $type: "sh.unset.card.pictures", images: [use("3jzfcijpj2z2i")] });
    const images = [use("3jzfcijpj2z2i")];
    const labelled = saveContent(stored, { kind: "pictures", images, labels: ["sexual", "nudity"] });
    expect(labelled).toEqual({ ok: true, changed: true, record: { ...stored, labels: ["nudity", "sexual"] } });
    if (!labelled.ok) throw new Error("not saved");
    expect(saveContent(labelled.record, { kind: "pictures", images, labels: ["nudity", "sexual"] })).toEqual({
      ok: true,
      changed: false,
      record: labelled.record,
    });
    expect(saveContent(labelled.record, { kind: "pictures", images })).toEqual({
      ok: true,
      changed: true,
      record: stored,
    });
  });

  test("labels: a reader gets the known ones, each once, and a new card is written with them", () => {
    const record = {
      content: { $type: "sh.unset.card.article" as const, uri: "https://example.com/a" as const, title: "A" },
      labels: ["graphic-media", "spoiler", "porn", "porn"],
    };
    expect(cardBody(record)).toEqual({
      kind: "article",
      uri: "https://example.com/a",
      title: "A",
      labels: ["porn", "graphic-media"],
    });
    expect(cardBody({ ...record, labels: ["spoiler"] })).toEqual({
      kind: "article",
      uri: "https://example.com/a",
      title: "A",
    });
    const created = createContent(
      { kind: "projects", items: [{ title: "Shore" }], labels: ["graphic-media"] },
      "2026-12-15T07:00:00.000Z",
    );
    expect(created.ok && created.record.labels).toEqual(["graphic-media"]);
  });

  test("pictures: images are reordered, removed or given a new alt and crop; a new or repeated one is refused", () => {
    const stored = cardOf({
      $type: "sh.unset.card.pictures",
      images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2j"), use("3jzfcijpj2z2k")],
    });
    const images = [{ ...use("3jzfcijpj2z2k", "Rocks"), crop }, use("3jzfcijpj2z2i")];
    expect(saveContent(stored, { kind: "pictures", show: "carousel", images })).toEqual({
      ok: true,
      changed: true,
      record: { ...stored, content: { $type: "sh.unset.card.pictures", show: "carousel", images } },
    });
    expect(saveContent(stored, { kind: "pictures", images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2z")] })).toEqual({
      ok: false,
      code: "image_new",
      field: "images/1",
    });
    expect(saveContent(stored, { kind: "pictures", images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2i")] })).toEqual({
      ok: false,
      code: "image_repeat",
      field: "images/1",
    });
    expect(saveContent(stored, { kind: "pictures", images: [use("3jzfcijpj2z2j", "x".repeat(2001))] })).toEqual({
      ok: false,
      code: "text_too_long",
      field: "images/0/alt",
    });
  });

  test("sending back the read writes nothing for skills, projects and pictures, with images and optional keys", () => {
    const skills = cardOf({ $type: "sh.unset.card.skills", items: ["Rust", "Svelte"] });
    expect(saveContent(skills, { kind: "skills", items: ["Rust", "Svelte"] })).toEqual({
      ok: true,
      changed: false,
      record: skills,
    });
    const projects = cardOf({
      $type: "sh.unset.card.projects",
      title: "Work",
      show: "full",
      items: [
        {
          title: "Shore",
          tag: "2026",
          description: "A walk",
          uri: "https://example.com",
          image: { ...use("3jzfcijpj2z2i"), crop },
        },
        // The read leaves out an address that is not http or https.
        { title: "Harbour", uri: "ftp://example.com" },
      ],
    });
    expect(
      saveContent(projects, {
        kind: "projects",
        title: "Work",
        show: "full",
        items: [
          {
            title: "Shore",
            tag: "2026",
            description: "A walk",
            uri: "https://example.com",
            image: { ...use("3jzfcijpj2z2i"), crop },
          },
          { title: "Harbour" },
        ],
      }),
    ).toEqual({ ok: true, changed: false, record: projects });
    const pictures = cardOf({
      $type: "sh.unset.card.pictures",
      show: "mosaic",
      images: [{ ...use("3jzfcijpj2z2i"), crop }, use("3jzfcijpj2z2j", "")],
    });
    expect(
      saveContent(pictures, {
        kind: "pictures",
        show: "mosaic",
        images: [{ ...use("3jzfcijpj2z2i"), crop }, use("3jzfcijpj2z2j", "")],
      }),
    ).toEqual({ ok: true, changed: false, record: pictures });
  });

  test("a project item's address that is not http or https is uri_scheme at its place", () => {
    const stored = cardOf({ $type: "sh.unset.card.projects", items: [{ title: "Shore" }] });
    expect(
      saveContent(stored, {
        kind: "projects",
        items: [
          { title: "Shore", uri: "https://example.com" },
          { title: "Harbour", uri: "javascript:alert(1)" },
        ],
      }),
    ).toEqual({ ok: false, code: "uri_scheme", field: "items/1/uri" });
  });

  test("a pictures card stored with a picture twice refuses a change that keeps both, and saves one without", () => {
    const stored = cardOf({
      $type: "sh.unset.card.pictures",
      images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2i")],
    });
    expect(saveContent(stored, { kind: "pictures", images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2i")] }).ok).toBe(
      true,
    );
    expect(
      saveContent(stored, { kind: "pictures", show: "one", images: [use("3jzfcijpj2z2i"), use("3jzfcijpj2z2i")] }),
    ).toEqual({
      ok: false,
      code: "image_repeat",
      field: "images/1",
    });
    expect(saveContent(stored, { kind: "pictures", images: [use("3jzfcijpj2z2i")] }).ok).toBe(true);
  });

  test("content for a markdown card is kind_mismatch; a stored image's broken crop is read as none", () => {
    const markdown = cardOf({ $type: "sh.unset.md.defs#document", text: "Shore" });
    expect(saveContent(markdown, { kind: "skills", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    const broken = cardOf({
      $type: "sh.unset.card.pictures",
      images: [{ ...use("3jzfcijpj2z2i"), crop: { ...crop, aspect: "4:3" } }],
    });
    expect(saveContent(broken, { kind: "pictures", images: [] })).toMatchObject({ ok: true, changed: true });
  });
});
