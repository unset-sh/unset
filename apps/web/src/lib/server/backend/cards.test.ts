import { describe, expect, test } from "vitest";
import type { DocumentDraft, DocumentSave } from "../accounts/index.ts";
import type { Accounts } from "./accounts.ts";
import { deadline, over, problem, respondWith, TOKEN } from "./accounts-test-fixtures.ts";

const RKEY = "3jzfcijpj2z2a";
const DRAFT_ID = "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b";

describe("backend cards", () => {
  test.each([
    { visibility: "friends", card: { cid: "bafynew", visibility: "friends" } },
    { visibility: null, card: { cid: "bafynew" } },
  ] as const)("card_visibility_$visibility_sends_the_old_cid_and_keeps_the_new_one", async ({ visibility, card }) => {
    const { accounts, seen } = over(200, card);
    const signal = deadline();
    expect(await accounts.setCardVisibility(TOKEN, RKEY, "bafyold", visibility, signal)).toStrictEqual({
      ok: true,
      card,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: `http://backend.internal:3000/me/page/cards/${RKEY}/visibility`,
      method: "PUT",
      body: { cid: "bafyold", visibility },
    });
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test.each([
    [409, "conflict", { ok: false, code: "profile.conflict" }],
    [404, "not_found", { ok: false, code: "profile.conflict" }],
    [401, "session_ended", { ok: false, code: "login.session_ended", sessionEnded: true }],
    [503, "authorization_unavailable", { ok: false, code: "service.unavailable" }],
  ] as const)("card_visibility_preserves_%s_%s", async (status, code, expected) => {
    expect(
      await over(status, problem(status, code)).accounts.setCardVisibility(
        TOKEN,
        RKEY,
        "bafyold",
        "friends",
        deadline(),
      ),
    ).toEqual(expected);
  });

  test("document_save_keeps_all_draft_variants_and_partial_results_in_order", async () => {
    const documents = [
      {
        rkey: RKEY,
        cid: "bafyold",
        audience: "friends",
        text: "Updated words",
        layout: { x: 0, y: 0, w: 2, h: 1 },
        surface: "plain",
      },
      { rkey: "3jzfcijpj2z2d", cid: "bafydelete", delete: true },
      { rkey: "3jzfcijpj2z2c", cid: "bafyplace", place: true, layout: { x: 2, y: 0, w: 2, h: 1 } },
      {
        rkey: "",
        cid: "",
        content: { kind: "links", items: [{ uri: "https://example.invalid/", label: "Example" }] },
      },
      {
        rkey: "",
        cid: "",
        content: { kind: "contact", buttons: [{ type: "email", address: "fixture@example.invalid" }] },
      },
      { rkey: "3jzfcijpj2z2s", cid: "bafyskills", content: { kind: "skills", items: ["Svelte"] } },
      {
        rkey: "3jzfcijpj2z2p",
        cid: "bafyprojects",
        content: { kind: "projects", items: [{ title: "Example", image: { draft: DRAFT_ID, alt: "Fixture" } }] },
      },
      {
        rkey: "3jzfcijpj2z2i",
        cid: "bafypictures",
        content: {
          kind: "pictures",
          images: [
            {
              draft: DRAFT_ID,
              alt: "Fixture",
              crop: { aspect: "1:1", x: 0, y: 0, width: 10000, height: 10000 },
            },
          ],
        },
        layout: { x: 0, y: 1, w: 2, h: 2 },
        surface: "plain",
      },
      {
        rkey: "3jzfcijpj2z2e",
        cid: "bafycode",
        content: { kind: "code", text: "const value = 1;", language: "typescript", fileName: "example.ts" },
      },
      {
        rkey: "3jzfcijpj2z2b",
        cid: "bafyarticle",
        content: {
          kind: "article",
          uri: "https://example.invalid/post",
          title: "Example",
          publishedAt: "2026-12-01T00:00:00.000Z",
        },
      },
      { rkey: "3jzfcijpj2z2r", cid: "bafyrestyle", restyle: true, surface: "plain" },
    ] as const satisfies readonly DocumentDraft[];
    const original = structuredClone(documents);
    const save = {
      saved: [{ rkey: RKEY, cid: "bafynew", index: 0 }],
      deleted: [{ rkey: "3jzfcijpj2z2d", index: 1 }],
      conflicts: [{ rkey: "3jzfcijpj2z2c", index: 2 }],
      refused: [{ rkey: "", code: "uri_scheme", index: 3, field: "items/0/uri" }],
      unsaved: documents.slice(4).map((document, index) => ({ rkey: document.rkey, index: index + 4 })),
      stopped: "scope_missing",
    } satisfies DocumentSave;
    const { accounts, seen } = over(200, save);
    const signal = deadline();
    expect(await accounts.saveDocuments(TOKEN, documents, signal)).toStrictEqual({ ok: true, save });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: "http://backend.internal:3000/me/page/documents",
      method: "PATCH",
    });
    expect(seen[0]?.body).toStrictEqual({ documents: original });
    expect(documents).toStrictEqual(original);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
  });

  test("an_empty_document_save_stays_successful_without_a_stopped_property", async () => {
    const save = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };
    expect(await over(200, save).accounts.saveDocuments(TOKEN, [], deadline())).toStrictEqual({ ok: true, save });
  });

  test.each([
    [401, "session_ended", { ok: false, code: "login.session_ended", sessionEnded: true }],
    [400, "invalid_request", { ok: false, code: "profile.invalid" }],
    [503, "pds_unreachable", { ok: false, code: "profile.pds_unavailable" }],
  ] as const)("document_save_preserves_%s_%s", async (status, code, expected) => {
    expect(await over(status, problem(status, code)).accounts.saveDocuments(TOKEN, [], deadline())).toEqual(expected);
  });

  test("a_first_page_is_told_apart_by_the_read_and_named_by_the_save", async () => {
    const read = { cards: [], noPage: true };
    expect(await over(200, read).accounts.ownCards(TOKEN, deadline())).toEqual({ ok: true, ...read });
    const save = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };
    const { accounts, seen } = over(200, save);
    await accounts.saveDocuments(TOKEN, [], deadline(), true);
    expect(seen[0]?.body).toStrictEqual({ documents: [], firstPage: true });
  });

  test("own_cards_keeps_its_bodyless_authenticated_request_and_ordinary_refusal", async () => {
    const cards = [{ kind: "text", text: "", rkey: RKEY, cid: "bafyold" }];
    const { accounts, seen } = over(200, { cards });
    const signal = deadline();
    expect(await accounts.ownCards(TOKEN, signal)).toEqual({ ok: true, cards });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "http://backend.internal:3000/me/page/documents", method: "GET" });
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]?.headers.has("cookie")).toBe(false);
    expect(seen[0]?.signal).toBe(signal);
    expect(await over(403, problem(403, "forbidden")).accounts.ownCards(TOKEN, deadline())).toEqual({
      ok: false,
      code: "profile.forbidden",
    });
  });

  test.each([
    {
      name: "card_visibility",
      run: (accounts: Accounts, signal: AbortSignal) =>
        accounts.setCardVisibility(TOKEN, RKEY, "bafyold", "friends", signal),
    },
    {
      name: "document_save",
      run: (accounts: Accounts, signal: AbortSignal) => accounts.saveDocuments(TOKEN, [], signal),
    },
    {
      name: "own_cards",
      run: (accounts: Accounts, signal: AbortSignal) => accounts.ownCards(TOKEN, signal),
    },
  ])("$name_throws_when_the_transport_fails", async ({ run }) => {
    const { accounts } = respondWith(() => {
      throw new TypeError("synthetic backend unavailable");
    });
    await expect(run(accounts, deadline())).rejects.toThrow("service.unavailable");
  });
});
