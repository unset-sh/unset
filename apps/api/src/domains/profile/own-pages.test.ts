// One save across the repo and the personal space: each draft goes to the store that holds its card, a new card to
// the one the page's level puts it in, and every answer keeps the draft's place in the request.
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
  narrowings: async () => [],
  moveInside: () => Promise.reject(new Error("no card has to move")),
};

/** A store whose commit read fails, so a save stops at once and answers every draft it was given as unsaved. */
function store(page: unknown, asked: string[], name: string): CardRepo {
  return {
    loadPage: async () => ({ ok: true, value: page }),
    latestCommit: async () => {
      asked.push(name);
      return { ok: false, failure: "pds_unreachable" };
    },
  } as unknown as CardRepo;
}

const space = {
  $type: "sh.unset.actor.page",
  cards: [{ uri: `at://${DID}/sh.unset.card/${PRIVATE}`, visibility: "owner-only" }],
};

describe("saving across the repo and the personal space", () => {
  test("a private card's draft goes to the space and the others to the repo, each keeping its place", async () => {
    const asked: string[] = [];
    const result = await saveOwnedPages(
      { public: store(null, asked, "repo"), private: store(space, asked, "space"), ...settled },
      DID,
      [
        { rkey: "3jzfcijpj2z2a", cid: CID, text: "Public" },
        { rkey: PRIVATE, cid: CID, text: "Mine" },
      ],
      "2026-12-02T00:00:00.000Z",
    );
    expect(asked).toEqual(["repo", "space"]);
    expect(result.unsaved).toEqual([
      { rkey: "3jzfcijpj2z2a", index: 0 },
      { rkey: PRIVATE, index: 1 },
    ]);
  });

  test("a new card on a page that is not public starts in the space", async () => {
    const asked: string[] = [];
    await saveOwnedPages(
      {
        public: store({ $type: "sh.unset.actor.page", visibility: "signed-in" }, asked, "repo"),
        private: store(null, asked, "space"),
        ...settled,
      },
      DID,
      [{ rkey: "", cid: "", text: "New" }],
      "2026-12-02T00:00:00.000Z",
    );
    expect(asked).toEqual(["space"]);
  });
});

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
