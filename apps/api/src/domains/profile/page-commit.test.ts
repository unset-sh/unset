import { expect, test } from "bun:test";
import { documentCommit } from "./page-commit.ts";
import { CARD_COLLECTION } from "./public-page.ts";
import { PAGE_COLLECTION } from "./visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const NOW = "2026-11-28T12:00:00.000Z";
const KEPT = "2026-10-01T00:00:00.000Z";
const CARD = {
  $type: CARD_COLLECTION,
  content: { $type: "sh.unset.md.defs#document", text: "Shore" },
  createdAt: KEPT,
};

test("a text update is the card alone", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [{ uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a` }],
      visibility: "signed-in",
      createdAt: KEPT,
    },
    cards: [{ op: "update", rkey: "3jzfcijpj2z2a", record: CARD }],
    now: NOW,
  });
  expect(commit).toEqual({
    ok: true,
    writes: [{ op: "update", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a", record: CARD }],
  });
});

test("a new card appends its uri on the same commit and keeps the page's other fields", () => {
  const rkey = "3jzfcijpj2z2c";
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [{ uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a` }],
      visibility: "owner-only",
      createdAt: KEPT,
      note: "kept",
    },
    cards: [{ op: "create", rkey, record: CARD }],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes.map((write) => write.collection)).toEqual([CARD_COLLECTION, PAGE_COLLECTION]);
  expect(commit.writes[1]).toEqual({
    op: "update",
    collection: PAGE_COLLECTION,
    rkey: "self",
    record: {
      cards: [
        { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a` },
        { uri: `at://${DID}/${CARD_COLLECTION}/${rkey}` },
      ],
      visibility: "owner-only",
      createdAt: KEPT,
      note: "kept",
      $type: PAGE_COLLECTION,
    },
  });
  expect(commit.writes[0]?.record).not.toHaveProperty("surface");
});

test("a new card keeps every stored entry's layout and extra fields, and is appended with none", () => {
  const stored = [
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a` },
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2b`, layout: { x: 0, y: 0, w: 3, h: 2 } },
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2d`, layout: { x: 3, y: 0, w: 2, h: 1 } },
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2e`, layout: { x: 0, y: 2, w: 5, h: 1 }, later: "kept" },
  ];
  const commit = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: stored, createdAt: KEPT },
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes[1]?.record.cards).toEqual([...stored, { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2c` }]);
});

test("a page whose layout breaks the lexicon is invalid and not rewritten", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [{ uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a`, layout: { x: -1, y: 0, w: 0, h: 1 } }],
    },
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    now: NOW,
  });
  expect(commit).toEqual({ ok: false, code: "page_invalid" });
});

test("a first page is created with the new uri and createdAt", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: null,
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes[1]).toMatchObject({
    op: "create",
    rkey: "self",
    record: { createdAt: NOW, cards: [{ uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2c` }] },
  });
  expect(commit.writes[1]?.record).not.toHaveProperty("visibility");
});

test("a page that would pass the lexicon's 100 cards is page_full, and a stored page that is not valid is page_invalid", () => {
  const listed = Array.from({ length: 99 }, (_, index) => ({
    uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z${String(index).padStart(2, "2")}`,
  }));
  const full = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: listed, createdAt: KEPT },
    cards: [
      { op: "create", rkey: "3jzfcijpj3z2a", record: CARD },
      { op: "create", rkey: "3jzfcijpj3z2b", record: CARD },
    ],
    now: NOW,
  });
  expect(full).toEqual({ ok: false, code: "page_full" });
  const invalid = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: "not a list" },
    cards: [{ op: "create", rkey: "3jzfcijpj3z2a", record: CARD }],
    now: NOW,
  });
  expect(invalid).toEqual({ ok: false, code: "page_invalid" });
});
