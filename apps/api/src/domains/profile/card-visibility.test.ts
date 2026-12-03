// Moving a card between the repo and the personal space when its level changes, over two in-memory stores.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { rehomeCards, setCardVisibility } from "./card-visibility.ts";
import { readOwnedDocuments } from "./own-documents.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const RKEY = "3jzfcijpj2z2a";
const URI = `at://${DID}/sh.unset.card/${RKEY}`;
const NOW = "2026-12-02T00:00:00.000Z";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Hi" } };

function store(records: Map<string, unknown>, name: string) {
  let head = 0;
  const repo: CardRepo = {
    latestCommit: async () => ({ ok: true, cid: `${name}${head}` }),
    loadPage: async () => ({ ok: true, value: records.get("page/self") ?? null }),
    loadCard: async (_did, rkey) => {
      const value = records.get(`card/${rkey}`);
      return value === undefined ? { ok: false, failure: "not_found" } : { ok: true, value, cid: `${name}-cid` };
    },
    listRecords: async () => ({ ok: true, records: [] }),
    allocateRkey: () => "unused",
    uploadPicture: async () => ({ ok: false, failure: "failed" }),
    recordCid: async () => "unused",
    applyWrites: async (_did, writes, swap) => {
      if (swap !== `${name}${head}`) return { ok: false, failure: "conflict" };
      head += 1;
      for (const write of writes) {
        const key = `${write.collection === "sh.unset.card" ? "card" : "page"}/${write.rkey}`;
        if (write.op === "delete") records.delete(key);
        else records.set(key, write.record);
      }
      return {
        ok: true,
        records: writes.filter((w) => w.op !== "delete").map((w) => ({ rkey: w.rkey, cid: `${name}-cid` })),
      };
    },
  };
  return repo;
}

const world = (pageLevel?: string) => {
  const open = new Map<string, unknown>([
    [
      "page/self",
      {
        $type: "sh.unset.actor.page",
        cards: [{ uri: URI, layout: { x: 0, y: 0, w: 2, h: 1 } }],
        ...(pageLevel ? { visibility: pageLevel } : {}),
        createdAt: NOW,
      },
    ],
    [`card/${RKEY}`, CARD],
  ]);
  const closed = new Map<string, unknown>();
  return { open, closed, stores: { public: store(open, "repo"), private: store(closed, "space") } };
};

describe("changing a card's level", () => {
  test("a public card made owner-only moves into the space with its layout, and out of the repo", async () => {
    const w = world();
    expect(await setCardVisibility(w.stores, DID, RKEY, "repo-cid", "owner-only", NOW)).toEqual({
      ok: true,
      cid: "space-cid",
      visibility: "owner-only",
    });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.get("page/self")).toMatchObject({
      cards: [{ uri: URI, layout: { x: 0, y: 0, w: 2, h: 1 }, visibility: "owner-only" }],
    });
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get("page/self")).toMatchObject({ cards: [] });
  });

  test("a private card made public again comes back to the repo, and signed-in to owner-only stays in the space", async () => {
    const w = world();
    await setCardVisibility(w.stores, DID, RKEY, "repo-cid", "signed-in", NOW);
    expect(await setCardVisibility(w.stores, DID, RKEY, "space-cid", "owner-only", NOW)).toMatchObject({ ok: true });
    expect(w.closed.get("page/self")).toMatchObject({ cards: [{ uri: URI, visibility: "owner-only" }] });
    expect(await setCardVisibility(w.stores, DID, RKEY, "space-cid", null, NOW)).toEqual({ ok: true, cid: "repo-cid" });
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
  });

  test("on a page for signed-in members, following the page keeps the card in the space", async () => {
    const w = world("signed-in");
    await setCardVisibility(w.stores, DID, RKEY, "repo-cid", null, NOW);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.get("page/self")).toMatchObject({ cards: [{ uri: URI }] });
  });

  test("a card changed since the editor read it is a conflict, and nothing moves", async () => {
    const w = world();
    expect(await setCardVisibility(w.stores, DID, RKEY, "stale", "owner-only", NOW)).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(w.closed.size).toBe(0);
  });
});

describe("a move that failed part way", () => {
  // The card was written to its new store and the old one kept it: a copy in both.
  const halfMoved = () => {
    const w = world();
    w.closed.set(`card/${RKEY}`, CARD);
    w.closed.set("page/self", {
      $type: "sh.unset.actor.page",
      cards: [{ uri: URI, visibility: "owner-only" }],
      createdAt: NOW,
    });
    return w;
  };

  test("trying private again keeps the space's copy and takes the public one away", async () => {
    const w = halfMoved();
    expect(await setCardVisibility(w.stores, DID, RKEY, "space-cid", "owner-only", NOW)).toMatchObject({ ok: true });
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get("page/self")).toMatchObject({ cards: [] });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
  });

  test("trying public again keeps the repo's copy and takes the private one away", async () => {
    const w = halfMoved();
    expect(await setCardVisibility(w.stores, DID, RKEY, "space-cid", null, NOW)).toEqual({ ok: true, cid: "repo-cid" });
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
  });
});

describe("after the page's own level changes", () => {
  test("a card that follows the page goes private with it, and comes back when the page is public again", async () => {
    const w = world("owner-only");
    expect(await rehomeCards(w.stores, DID, NOW, readOwnedDocuments)).toBe(0);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    const page = w.open.get("page/self") as Record<string, unknown>;
    w.open.set("page/self", { ...page, visibility: "public" });
    expect(await rehomeCards(w.stores, DID, NOW, readOwnedDocuments)).toBe(0);
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
  });

  test("a card already where its level puts it stays", async () => {
    const w = world();
    expect(await rehomeCards(w.stores, DID, NOW, readOwnedDocuments)).toBe(0);
    expect(w.closed.size).toBe(0);
  });
});
