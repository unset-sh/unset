import { describe, expect, test } from "bun:test";
import { saveContent } from "./save-content.ts";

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
    // The cases of web's mailtoHref tests (apps/web/src/lib/components/profile/cards/bodies.test.ts), and an empty one.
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

  test("content of another kind, or a stored value that is not a card, is kind_mismatch", () => {
    expect(saveContent(contact, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent(null, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent({ ...links, content: [] }, { kind: "links", items: [] })).toEqual({
      ok: false,
      code: "kind_mismatch",
    });
  });

  test("a stored record that breaks the lexicon elsewhere is kind_mismatch: the editor could not have read it", () => {
    expect(saveContent({ ...links, createdAt: "yesterday" }, { kind: "links", items: [site] })).toEqual({
      ok: false,
      code: "kind_mismatch",
    });
  });
});
