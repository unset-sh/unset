import { expect, test } from "bun:test";
import { CARD_COLLECTION, documentCommit, PAGE_COLLECTION } from "./document-writes.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const NOW = "2026-11-28T12:00:00.000Z";
const KEPT = "2026-10-01T00:00:00.000Z";
const CARD = { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: "Shore" }, createdAt: KEPT };

test("a text update is the card alone", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: [{ uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a` }], visibility: "signed-in", createdAt: KEPT },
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
  expect(commit.writes[0]?.record).not.toHaveProperty("width");
  expect(commit.writes[0]?.record).not.toHaveProperty("surface");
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
