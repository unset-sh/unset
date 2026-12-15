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
    places: [{ rkey: "3jzfcijpj2z2a" }],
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
    places: [{ rkey: "3jzfcijpj2z2a" }, { rkey }],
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
    places: [{ rkey: "3jzfcijpj2z2c" }],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes[1]?.record?.cards).toEqual([...stored, { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2c` }]);
});

test("a stored entry whose layout breaks the lexicon is kept as it is; only the new entry is judged", () => {
  const broken = { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2a`, layout: { x: -1, y: 0, w: 0, h: 1 } };
  const commit = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: [broken] },
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    places: [{ rkey: "3jzfcijpj2z2c" }],
    now: NOW,
  });
  expect(commit.ok && commit.writes[1]?.record?.cards).toEqual([
    broken,
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj2z2c` },
  ]);
  const placedBroken = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: [] },
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    places: [{ rkey: "3jzfcijpj2z2c", layout: { x: -1, y: 0, w: 0, h: 1 } }],
    now: NOW,
  });
  expect(placedBroken).toEqual({ ok: false, code: "page_invalid" });
});

test("a first page is created with the new uri and createdAt", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: null,
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    places: [{ rkey: "3jzfcijpj2z2c" }],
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

test("a page that would pass the lexicon's 100 cards is page_full, and a stored list that is not one is replaced", () => {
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
    places: [{ rkey: "3jzfcijpj3z2a" }, { rkey: "3jzfcijpj3z2b" }],
    now: NOW,
  });
  expect(full).toEqual({ ok: false, code: "page_full" });
  const invalid = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: "not a list" },
    cards: [{ op: "create", rkey: "3jzfcijpj3z2a", record: CARD }],
    places: [{ rkey: "3jzfcijpj3z2a" }],
    now: NOW,
  });
  expect(invalid.ok && invalid.writes[1]?.record?.cards).toEqual([
    { uri: `at://${DID}/${CARD_COLLECTION}/3jzfcijpj3z2a` },
  ]);
});

const uri = (rkey: string) => `at://${DID}/${CARD_COLLECTION}/${rkey}`;

test("nothing changed on the page writes no page", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [{ uri: uri("3jzfcijpj2z2a"), layout: { x: 0, y: 0, w: 3, h: 2 } }, { uri: uri("3jzfcijpj2z2b") }],
      createdAt: KEPT,
    },
    cards: [],
    places: [
      { rkey: "3jzfcijpj2z2a", layout: { x: 0, y: 0, w: 3, h: 2 } },
      { rkey: "3jzfcijpj2z2b", layout: null },
    ],
    now: NOW,
  });
  expect(commit).toEqual({ ok: true, writes: [] });
});

test("a layout change rewrites only that entry's layout, and null removes one", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [
        { uri: uri("3jzfcijpj2z2a"), layout: { x: 0, y: 0, w: 3, h: 2 }, later: "kept" },
        { uri: uri("3jzfcijpj2z2b"), layout: { x: 3, y: 0, w: 2, h: 1 } },
        { uri: uri("3jzfcijpj2z2d") },
      ],
      visibility: "public",
      createdAt: KEPT,
    },
    cards: [],
    places: [
      { rkey: "3jzfcijpj2z2a", layout: { x: 1, y: 0, w: 4, h: 2 } },
      { rkey: "3jzfcijpj2z2b", layout: null },
      { rkey: "3jzfcijpj2z2d" },
    ],
    now: NOW,
  });
  expect(commit).toEqual({
    ok: true,
    writes: [
      {
        op: "update",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: {
          $type: PAGE_COLLECTION,
          cards: [
            { uri: uri("3jzfcijpj2z2a"), layout: { x: 1, y: 0, w: 4, h: 2 }, later: "kept" },
            { uri: uri("3jzfcijpj2z2b") },
            { uri: uri("3jzfcijpj2z2d") },
          ],
          visibility: "public",
          createdAt: KEPT,
        },
      },
    ],
  });
});

test("named cards fill their own places in the save's order; unnamed entries stay where they are", () => {
  const picture = { uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2p` };
  const elsewhere = { uri: "at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/sh.unset.card/3jzfcijpj2z2a" };
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [
        { uri: uri("3jzfcijpj2z2a") },
        picture,
        { uri: uri("3jzfcijpj2z2b") },
        elsewhere,
        { uri: uri("3jzfcijpj2z2d") },
        { uri: uri("3jzfcijpj2z2a"), later: "a second entry" },
      ],
      createdAt: KEPT,
    },
    // The picture card is not the editor's, so the save does not name it.
    cards: [{ op: "create", rkey: "3jzfcijpj2z2c", record: CARD }],
    places: [
      { rkey: "3jzfcijpj2z2d" },
      { rkey: "3jzfcijpj2z2c" },
      { rkey: "3jzfcijpj2z2a" },
      { rkey: "3jzfcijpj2z2b" },
    ],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes[1]?.record?.cards).toEqual([
    { uri: uri("3jzfcijpj2z2d") },
    picture,
    { uri: uri("3jzfcijpj2z2c") },
    elsewhere,
    { uri: uri("3jzfcijpj2z2a") },
    { uri: uri("3jzfcijpj2z2a"), later: "a second entry" },
    { uri: uri("3jzfcijpj2z2b") },
  ]);
});

test("a delete removes the card record and every entry for it, in the same commit", () => {
  const commit = documentCommit({
    did: DID,
    existingPage: {
      $type: PAGE_COLLECTION,
      cards: [{ uri: uri("3jzfcijpj2z2a") }, { uri: uri("3jzfcijpj2z2b") }, { uri: uri("3jzfcijpj2z2a") }],
      createdAt: KEPT,
    },
    cards: [{ op: "delete", rkey: "3jzfcijpj2z2a" }],
    places: [],
    now: NOW,
  });
  expect(commit).toEqual({
    ok: true,
    writes: [
      { op: "delete", collection: CARD_COLLECTION, rkey: "3jzfcijpj2z2a" },
      {
        op: "update",
        collection: PAGE_COLLECTION,
        rkey: "self",
        record: { $type: PAGE_COLLECTION, cards: [{ uri: uri("3jzfcijpj2z2b") }], createdAt: KEPT },
      },
    ],
  });
});

test("a full page takes a new card when a delete makes room", () => {
  const digits = "abcdefghij";
  const listed = Array.from({ length: 100 }, (_, index) => ({
    uri: uri(`3jzfcijpj2z${digits[Math.floor(index / 10)]}${digits[index % 10]}`),
  }));
  const commit = documentCommit({
    did: DID,
    existingPage: { $type: PAGE_COLLECTION, cards: listed, createdAt: KEPT },
    cards: [
      { op: "delete", rkey: "3jzfcijpj2zaa" },
      { op: "create", rkey: "3jzfcijpj3z2a", record: CARD },
    ],
    places: [{ rkey: "3jzfcijpj3z2a" }],
    now: NOW,
  });
  expect(commit.ok).toBe(true);
  if (!commit.ok) return;
  expect(commit.writes[2]?.record?.cards).toHaveLength(100);
});

test("a card placed twice, written twice, or deleted and placed is card_repeated and writes nothing", () => {
  const existingPage = {
    $type: PAGE_COLLECTION,
    cards: [{ uri: uri("3jzfcijpj2z2a") }, { uri: uri("3jzfcijpj2z2b") }],
    createdAt: KEPT,
  };
  for (const [cards, places] of [
    [[], [{ rkey: "3jzfcijpj2z2b" }, { rkey: "3jzfcijpj2z2a" }, { rkey: "3jzfcijpj2z2a" }]],
    [
      [
        { op: "update", rkey: "3jzfcijpj2z2a", record: CARD },
        { op: "delete", rkey: "3jzfcijpj2z2a" },
      ],
      [],
    ],
    [[{ op: "delete", rkey: "3jzfcijpj2z2a" }], [{ rkey: "3jzfcijpj2z2a" }]],
  ] as const) {
    expect(documentCommit({ did: DID, existingPage, cards, places, now: NOW })).toEqual({
      ok: false,
      code: "card_repeated",
    });
  }
});
