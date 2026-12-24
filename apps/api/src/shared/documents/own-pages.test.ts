// One save across the repo and the personal space: each draft is checked as its own store asks and keeps its place in
// the request. Which store a draft goes to is in app-tests/unfinished-narrowing.integration.test.ts.
import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardLoad, CardRepo } from "./card-repo.ts";
import { type DocumentDraft, inReadingOrder, saveOwnedPages } from "./own-documents.ts";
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
    sending: () => Promise.resolve(),
    sentOn: () => Promise.resolve(undefined),
    known: () => Promise.resolve({ newest: null, level: null, indexed: new Map() }),
    behind: () => Promise.resolve(),
  },
  moveInside: () => Promise.reject(new Error("no card has to move")),
  readPicture: () => Promise.reject(new Error("no picture is put back")),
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
        { rkey: "3jzfcijpj2z2a", cid: CID, audience: "public", text: "Public" },
        { rkey: PRIVATE, cid: CID, audience: "public", text: "Mine" },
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
  /** A public page with nothing on it. */
  const OPEN = { $type: "sh.unset.actor.page", visibility: "public", createdAt: "2026-10-01T00:00:00.000Z" };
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
    ["the personal space", { public: store(OPEN), private: store(listing("owner-only")) }],
    ["the repo", { public: store(listing("owner-only")), private: store(null) }],
  ])("%s, is a conflict and is not made again", async (_where, stores) => {
    const result = await saveOwnedPages(
      { ...stores, ...settled },
      DID,
      [{ rkey: "", cid: "", key: KEY, audience: "public", text: "Mine" }],
      "2026-12-22T00:00:00.000Z",
    );
    expect(result).toMatchObject({ saved: [], conflicts: [{ rkey: "", index: 0 }], unsaved: [], refused: [] });
  });

  /** A store whose page lists nothing, which answers `card` when asked for the key itself, and takes a save. */
  const answering = (card: CardLoad, page: unknown = OPEN) => {
    const written: string[] = [];
    const repo = {
      ...store(page),
      loadCard: async () => card,
      applyWrites: async (_did: Did, writes: readonly { readonly rkey: string }[]) => {
        written.push(...writes.map(({ rkey }) => rkey));
        return { ok: true, records: writes.map(({ rkey }) => ({ rkey, cid: CID })) };
      },
    } as unknown as CardRepo;
    return { repo, written };
  };
  const card = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Mine" } };
  const NONE: CardLoad = { ok: false, failure: "not_found" };
  const closed = { $type: "sh.unset.actor.page", visibility: "only-me", createdAt: "2026-10-01T00:00:00.000Z" };
  const create = { rkey: "", cid: "", key: KEY, audience: "public", text: "Mine" } as const;
  const save = (open: CardRepo, own: CardRepo, draft: DocumentDraft = create, firstPage = false) => {
    const stores = { public: open, private: own, ...settled };
    return saveOwnedPages(stores, DID, [draft], "2026-12-22T00:00:00.000Z", undefined, undefined, undefined, firstPage);
  };

  test.each([
    ["the personal space", OPEN],
    ["the repo", closed],
  ])("%s, on no page, is a conflict all the same", async (where, page) => {
    const [empty, holding] = [answering(NONE, page), answering({ ok: true, value: card, cid: CID })];
    const result = await (where === "the repo"
      ? save({ ...holding.repo, loadPage: (did) => empty.repo.loadPage(did) }, empty.repo)
      : save(empty.repo, holding.repo));
    expect(result).toMatchObject({ saved: [], conflicts: [{ rkey: "", index: 0 }], unsaved: [], refused: [] });
    expect([...empty.written, ...holding.written]).toEqual([]);
  });

  test("is not known when that store gives no answer for it: nothing is made, and the member is told", async () => {
    const [open, own] = [answering(NONE), answering({ ok: false, failure: "pds_unreachable" })];
    const result = await save(open.repo, own.repo);
    expect(result).toMatchObject({ saved: [], unsaved: [{ rkey: "", index: 0 }], stopped: "pds_unreachable" });
    expect(open.written).toEqual([]);
  });

  test("a sign-in that never had the space still makes cards: it can have made none there", async () => {
    const [open, own] = [answering(NONE), answering({ ok: false, failure: "scope_missing" })];
    const unpermitted: CardRepo = {
      ...own.repo,
      loadPage: async () => ({ ok: false, failure: "scope_missing" }),
    };
    expect(await save(open.repo, unpermitted)).toMatchObject({ saved: [{ rkey: KEY, index: 0 }] });
    // But not a first page: a page the member closed may be there.
    const pageless = answering(NONE, null);
    expect(await save(pageless.repo, unpermitted, create, true)).toMatchObject({
      saved: [],
      conflicts: [{ index: 0 }],
    });
    expect(pageless.written).toEqual([]);
  });

  test("an edit of a card that is there needs no answer from the other store about it", async () => {
    const page = { ...closed, visibility: "public", cards: [{ uri: `at://${DID}/sh.unset.card/${KEY}` }] };
    const [open, own] = [
      answering({ ok: true, value: card, cid: CID }, page),
      answering({ ok: false, failure: "pds_unreachable" }),
    ];
    const edit = { rkey: KEY, cid: CID, audience: "public", text: "Mine, again" } as const;
    expect(await save(open.repo, own.repo, edit)).toMatchObject({ saved: [{ rkey: KEY, index: 0 }] });
  });
});

test("a deletion that another change replaced before it was sent is not sent", async () => {
  const KEY = "3jzfcijpj2z2a";
  const page = { $type: "sh.unset.actor.page", cards: [{ uri: `at://${DID}/sh.unset.card/${KEY}` }] };
  let sent = 0;
  const store = (value: unknown) =>
    ({
      latestCommit: async () => ({ ok: true, cid: CID }),
      loadPage: async () => ({ ok: true, value }),
      loadCard: async () => ({ ok: true, value: { content: {} }, cid: CID }),
      applyWrites: async () => {
        sent += 1;
        return { ok: true, records: [] };
      },
    }) as unknown as CardRepo;
  const row = { version: "1", state: "moving", rev: null } as const;
  const result = await saveOwnedPages(
    {
      public: store(page),
      private: store(space),
      ...settled,
      narrowings: {
        ...settled.narrowings,
        begin: async (_did, ask) => ({ ...ask, ...row }),
        update: async () => null,
        clear: async () => null,
      },
    },
    DID,
    [{ rkey: KEY, cid: CID, delete: true }],
    "2026-12-02T00:00:00.000Z",
  );
  expect(sent).toBe(0);
  expect(result).toMatchObject({ deleted: [], conflicts: [{ rkey: KEY, index: 0 }] });
});
