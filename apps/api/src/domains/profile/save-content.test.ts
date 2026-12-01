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
    for (const address of [
      "ada@example.com?subject=hi",
      "ada@example.com,eve@example.com",
      "ada example@example.com",
      "ada@@example.com",
      "ada",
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

  test("content of another kind, or a stored value that is not a card, is kind_mismatch", () => {
    expect(saveContent(contact, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent(null, { kind: "links", items: [] })).toEqual({ ok: false, code: "kind_mismatch" });
    expect(saveContent({ ...links, content: [] }, { kind: "links", items: [] })).toEqual({
      ok: false,
      code: "kind_mismatch",
    });
  });

  test("a stored field elsewhere in the record that breaks the lexicon is content_invalid without a field", () => {
    expect(saveContent({ ...links, createdAt: "yesterday" }, { kind: "links", items: [site] })).toEqual({
      ok: false,
      code: "content_invalid",
    });
  });
});
