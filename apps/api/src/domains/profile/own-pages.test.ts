// One save across the repo and the personal space: each draft is checked as its own store asks and keeps its place in
// the request. Which store a draft goes to is in server/http/unfinished-narrowing.integration.test.ts.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "../page/card-repo.ts";
import { inReadingOrder, saveOwnedPages } from "../page/own-documents.ts";
import type { TextScreen } from "../text-safety/screen.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const PRIVATE = "3jzfcijpj2z2p";

/** No change to fewer people is unfinished, and no card has to move. */
const settled = {
  narrowings: {
    of: () => Promise.resolve([]),
    begin: () => Promise.reject(new Error("no card is deleted")),
    update: () => Promise.reject(new Error("no change is unfinished")),
    clear: () => Promise.reject(new Error("no change is unfinished")),
  },
  moveInside: () => Promise.reject(new Error("no card has to move")),
};

const space = {
  $type: "sh.unset.actor.page",
  cards: [{ uri: `at://${DID}/sh.unset.card/${PRIVATE}`, visibility: "owner-only" }],
};

describe("the owner's cards in reading order", () => {
  const card = (rkey: string, x: number, y: number) =>
    ({ kind: "text", text: rkey, rkey, cid: CID, layout: { x, y, w: 1, h: 1 } }) as const;
  test("public and private cards are merged by place, top row first, then left to right", () => {
    const merged = inReadingOrder([card("a", 0, 0), card("c", 0, 1)], [card("b", 2, 0), card("d", 1, 1)]);
    expect(merged.map((each) => each.rkey)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("text checks across the two stores", () => {
  test("a private card is checked by the space's screen, a public one by the repo's", async () => {
    const seen: string[] = [];
    const screen = (name: string): TextScreen => ({
      refuses: () => {
        seen.push(name);
        return true;
      },
      saved: async () => {},
      settled: async () => {},
    });
    const card = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Old" } };
    const open = (page: unknown): CardRepo =>
      ({
        latestCommit: async () => ({ ok: true, cid: CID }),
        loadPage: async () => ({ ok: true, value: page }),
        loadCard: async () => ({ ok: true, value: card, cid: CID }),
      }) as unknown as CardRepo;
    const repoPage = { $type: "sh.unset.actor.page", cards: [{ uri: `at://${DID}/sh.unset.card/3jzfcijpj2z2a` }] };
    const result = await saveOwnedPages(
      { public: open(repoPage), private: open(space), ...settled },
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Public" },
        { rkey: PRIVATE, cid: CID, text: "Mine" },
      ],
      "2026-12-02T00:00:00.000Z",
      undefined,
      { public: screen("repo"), private: screen("space") },
    );
    expect(seen).toEqual(["repo", "space"]);
    expect(result.refused).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0, code: "content_refused" },
      { rkey: PRIVATE, index: 1, code: "content_refused" },
    ]);
  });
});

describe("a new card whose key is taken in the member's other store", () => {
  // The first save made it before the page's level, or the card's own, changed: made again it would be there twice.
  const KEY = "3jzfcijpj2z2k";
  const listing = (visibility?: string) => ({
    $type: "sh.unset.actor.page",
    ...(visibility === undefined ? {} : { visibility }),
    cards: [{ uri: `at://${DID}/sh.unset.card/${KEY}` }],
    createdAt: "2026-10-01T00:00:00.000Z",
  });
  const store = (page: unknown) =>
    ({
      latestCommit: async () => ({ ok: true, cid: CID }),
      loadPage: async () => ({ ok: true, value: page }),
      loadCard: async () => ({ ok: false, failure: "not_found" }),
      applyWrites: async () => {
        throw new Error("nothing is written");
      },
    }) as unknown as CardRepo;

  test.each([
    ["the personal space", { public: store(null), private: store(listing("owner-only")) }],
    ["the repo", { public: store(listing("owner-only")), private: store(null) }],
  ])("%s, is a conflict and is not made again", async (_where, stores) => {
    const result = await saveOwnedPages(
      { ...stores, ...settled },
      DID,
      [{ rkey: "", cid: "", key: KEY, text: "Mine" }],
      "2026-12-22T00:00:00.000Z",
    );
    expect(result).toMatchObject({ saved: [], conflicts: [{ rkey: "", index: 0 }], unsaved: [], refused: [] });
  });
});
