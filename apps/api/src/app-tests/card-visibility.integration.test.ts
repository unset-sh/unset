// Moving a card between the repo and the personal space when its level changes. The PDS stands in as two in-memory
// stores; the recorded changes are in Postgres.
import { moveLoosePictures } from "../modules/page/loose-pictures.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Pool } from "../libs/postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { checkedRead } from "../modules/image/served.ts";
import type { Did } from "../shared/identity/index.ts";
import type { CardRepo } from "../shared/documents/card-repo.ts";
import { type PictureFiles, pictureFiles, rehomeCards, setCardVisibility } from "../modules/page/card-visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const KINDS: Record<string, string> = {
  "sh.unset.card": "card",
  "sh.unset.actor.page": "page",
  "sh.unset.embed.image": "image",
};
const FILE_BYTES = new Uint8Array([1, 2, 3]);
const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const STORED = {
  $type: "blob",
  ref: { $link: FILE },
  mimeType: "image/webp",
  size: 3,
} as const;
const IMAGE = {
  $type: "sh.unset.embed.image",
  image: STORED,
  aspectRatio: { width: 4, height: 3 },
  createdAt: "2026-12-01T00:00:00.000Z",
};
const imageUse = (rkey: string, cid: string) => ({
  image: { uri: `at://${DID}/sh.unset.embed.image/${rkey}`, cid },
  alt: "",
});
const PICTURE_CARD = (rkey: string, cid: string) => ({
  $type: "sh.unset.card",
  content: { $type: "sh.unset.card.pictures", images: [imageUse(rkey, cid)] },
});
const RKEY = "3jzfcijpj2z2a";
const URI = `at://${DID}/sh.unset.card/${RKEY}`;
const NOW = "2026-12-02T00:00:00.000Z";
const NO_FILES: PictureFiles = { read: async () => undefined };
const CARD = {
  $type: "sh.unset.card",
  content: { $type: "sh.unset.md.defs#document", text: "Hi" },
};

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
});
afterAll(() => postgres.stop());
beforeEach(() => postgres.empty(database));

function store(records: Map<string, unknown>, name: string) {
  let head = 0;
  /** Pictures a commit wrote: listed at the CID `recordCid` named, as a PDS lists them. */
  const written = new Set<string>();
  const repo: CardRepo = {
    latestCommit: async () => ({ ok: true, cid: `${name}${head}` }),
    loadPage: async () => ({
      ok: true,
      value: records.get("page/self") ?? null,
    }),
    loadCard: async (_did, rkey) => {
      const value = records.get(`card/${rkey}`);
      return value === undefined ? { ok: false, failure: "not_found" } : { ok: true, value, cid: `${name}-cid` };
    },
    listRecords: async (_did, collection) => ({
      ok: true,
      records: [...records]
        .filter(([key]) => key.startsWith(`${KINDS[collection]}/`))
        .map(([key, value]) => ({
          rkey: key.split("/")[1] as string,
          cid: key.startsWith("card/") ? `${name}-cid` : written.has(key) ? `${name}-image-cid` : `${name}-${key}`,
          value,
        })),
    }),
    allocateRkey: () => `${name}-new`,
    uploadPicture: async (_did, bytes) =>
      bytes === FILE_BYTES ? { ok: true, file: STORED } : { ok: false, failure: "failed" },
    recordCid: async () => `${name}-image-cid`,
    applyWrites: async (_did, writes, swap) => {
      if (swap !== `${name}${head}`) return { ok: false, failure: "conflict" };
      head += 1;
      for (const write of writes) {
        const key = `${KINDS[write.collection]}/${write.rkey}`;
        if (write.op === "delete") records.delete(key);
        else {
          records.set(key, write.record);
          written.add(key);
        }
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
  const stores = {
    public: store(open, "repo"),
    private: store(closed, "space"),
  };
  const narrowings = createPageNarrowings(pool);
  const moves = (files: PictureFiles) => ({
    stores,
    files,
    narrowings,
    withdraw: async () => true,
    expect: async () => true,
    now: () => NOW,
    held: () => true,
  });
  return { open, closed, moves };
};

/** For a member whose account is active. */
const rehomed = (moves: Parameters<typeof rehomeCards>[0]) => rehomeCards(moves, DID, new Set(), async () => true);

describe("changing a card's level", () => {
  test("a public card made owner-only moves into the space with its layout, and out of the repo", async () => {
    const w = world();
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "owner-only")).toMatchObject({
      ok: true,
      cid: "space-cid",
      visibility: "owner-only",
    });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.get("page/self")).toMatchObject({
      cards: [
        {
          uri: URI,
          layout: { x: 0, y: 0, w: 2, h: 1 },
          visibility: "owner-only",
        },
      ],
    });
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get("page/self")).toMatchObject({ cards: [] });
  });

  test("a private card made public again comes back to the repo, and signed-in to owner-only stays in the space", async () => {
    const w = world();
    await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "signed-in");
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "space-cid", "owner-only")).toMatchObject({
      ok: true,
    });
    expect(w.closed.get("page/self")).toMatchObject({
      cards: [{ uri: URI, visibility: "owner-only" }],
    });
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "space-cid", null)).toEqual({
      ok: true,
      cid: "repo-cid",
    });
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
  });

  test("on a page for signed-in members, following the page keeps the card in the space", async () => {
    const w = world("signed-in");
    await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", null);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.get("page/self")).toMatchObject({ cards: [{ uri: URI }] });
  });

  test("a page that never named its level is written out as public with its first private card", async () => {
    const w = world();
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "friends")).toMatchObject({
      ok: true,
      visibility: "friends",
    });
    expect(w.open.get("page/self")).toEqual({
      $type: "sh.unset.actor.page",
      visibility: "public",
      cards: [],
      createdAt: NOW,
    });
    expect(w.closed.get("page/self")).toMatchObject({ cards: [{ uri: URI, visibility: "friends" }] });
  });

  test("it is not while the space holds cards from before, which a level nobody chose would open", async () => {
    const w = world();
    const OLD = "3jzfcijpj2z2c";
    w.closed.set("page/self", { $type: "sh.unset.actor.page", cards: [{ uri: `at://${DID}/sh.unset.card/${OLD}` }] });
    w.closed.set(`card/${OLD}`, CARD);
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "friends")).toMatchObject({
      ok: true,
    });
    expect(w.closed.has(`card/${RKEY}`)).toBe(true);
    expect(w.open.get("page/self")).not.toHaveProperty("visibility");
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(0);
    expect([...w.open.keys()]).toEqual(["page/self"]);
  });

  test("a card changed since the editor read it is a conflict, and nothing moves", async () => {
    const w = world();
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "stale", "owner-only")).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(w.open.get("page/self")).not.toHaveProperty("visibility");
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
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "space-cid", "owner-only")).toMatchObject({
      ok: true,
    });
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get("page/self")).toMatchObject({ cards: [] });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
  });

  test("trying public again keeps the repo's copy and takes the private one away", async () => {
    const w = halfMoved();
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "space-cid", null)).toEqual({
      ok: true,
      cid: "repo-cid",
    });
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
  });
});

describe("after the page's own level changes", () => {
  test("a card that follows the page goes private with it, and comes back when the page is public again", async () => {
    const w = world("owner-only");
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(0);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.open.has(`card/${RKEY}`)).toBe(false);
    const page = w.open.get("page/self") as Record<string, unknown>;
    w.open.set("page/self", { ...page, visibility: "public" });
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(0);
    expect(w.open.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.closed.has(`card/${RKEY}`)).toBe(false);
  });

  test.each([
    ["deleted", null],
    ["made again with no level chosen", { $type: "sh.unset.actor.page", cards: [], createdAt: NOW }],
  ])("a closed page whose record was %s elsewhere publishes none of its cards", async (_how, record) => {
    const w = world("owner-only");
    await rehomed(w.moves(NO_FILES));
    w.open.clear();
    if (record !== null) w.open.set("page/self", record);
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(0);
    expect([...w.open.keys()].filter((key) => key.startsWith("card/"))).toEqual([]);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
  });

  test("a card already where its level puts it stays", async () => {
    const w = world();
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(0);
    expect(w.closed.size).toBe(0);
  });
});

describe("a page sync after a level change", () => {
  const FILES: PictureFiles = {
    read: async (store) => (store === "public" ? FILE_BYTES : undefined),
  };

  test("moves a card left public, counts one whose picture cannot be read, and moves it on a later try", async () => {
    const w = world("owner-only");
    const PICTURES = "3jzfcijpj2z2b";
    const page = w.open.get("page/self") as { cards: unknown[] };
    w.open.set("page/self", {
      ...page,
      cards: [
        ...page.cards,
        {
          uri: `at://${DID}/sh.unset.card/${PICTURES}`,
          layout: { x: 2, y: 0, w: 2, h: 1 },
        },
      ],
    });
    w.open.set(`card/${PICTURES}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    expect((await rehomed(w.moves(NO_FILES))).unmoved).toBe(1);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(CARD);
    expect(w.open.has(`card/${PICTURES}`)).toBe(true);
    expect((await rehomed(w.moves(FILES))).unmoved).toBe(0);
    expect(w.open.has(`card/${PICTURES}`)).toBe(false);
    expect(w.closed.get(`card/${PICTURES}`)).toEqual(PICTURE_CARD("pic", "space-image-cid"));
  });

  test("leaves a picture card where it is while the picture check refuses or cannot answer", async () => {
    for (const verdict of ["refused", "unavailable"] as const) {
      const w = world("owner-only");
      const PICTURES = "3jzfcijpj2z2b";
      const page = w.open.get("page/self") as { cards: unknown[] };
      w.open.set("page/self", {
        ...page,
        cards: [
          ...page.cards,
          {
            uri: `at://${DID}/sh.unset.card/${PICTURES}`,
            layout: { x: 2, y: 0, w: 2, h: 1 },
          },
        ],
      });
      w.open.set(`card/${PICTURES}`, PICTURE_CARD("pic", "repo-image/pic"));
      w.open.set("image/pic", IMAGE);
      const files = pictureFiles({
        public: checkedRead(
          async () => ({ ok: true as const, bytes: FILE_BYTES }),
          async () => verdict,
          undefined,
        ),
        private: async () => ({ ok: false }),
      });
      expect((await rehomed(w.moves(files))).unmoved).toBe(1);
      expect(w.open.has(`card/${PICTURES}`)).toBe(true);
      expect(w.closed.has(`card/${PICTURES}`)).toBe(false);
    }
  });

  test("reads each picture from its own store's reader, and an unreadable one as missing", async () => {
    const files = pictureFiles({
      public: async (_did, rkey) => (rkey === "open" ? { ok: true, bytes: FILE_BYTES } : { ok: false }),
      private: async () => ({ ok: false }),
    });
    expect(await files.read("public", DID, "open", "cid")).toBe(FILE_BYTES);
    expect(await files.read("public", DID, "gone", "cid")).toBeUndefined();
    expect(await files.read("private", DID, "open", "cid")).toBeUndefined();
  });
});

describe("a card's pictures", () => {
  const FILES: PictureFiles = {
    read: async (store) => (store === "public" ? FILE_BYTES : undefined),
  };

  test("made private, its picture is copied into the space under its own key, and the repo keeps it until that is proven", async () => {
    const w = world();
    w.open.set(`card/${RKEY}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    expect(await setCardVisibility(w.moves(FILES), DID, RKEY, "repo-cid", "owner-only")).toMatchObject({
      ok: true,
    });
    expect(w.closed.get("image/pic")).toEqual(IMAGE);
    expect(w.closed.get(`card/${RKEY}`)).toEqual(PICTURE_CARD("pic", "space-image-cid"));
    expect(w.open.has("image/pic")).toBe(true);
    const move = (files: PictureFiles) => moveLoosePictures(w.moves(files), DID);
    expect(await move(FILES)).toEqual({ ended: "later", unproven: 1, stays: 0, unfit: [], unread: [] });
    expect(w.open.has("image/pic")).toBe(true);
    expect(await move({ read: async () => FILE_BYTES })).toEqual({
      ended: "done",
      unproven: 0,
      stays: 0,
      unfit: [],
      unread: [],
    });
    expect(w.open.has("image/pic")).toBe(false);
  });

  test("made private, a picture another public card still shows stays in the repo, and a space copy is reused", async () => {
    const w = world();
    w.open.set(`card/${RKEY}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("card/other", PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    w.closed.set("image/kept", IMAGE);
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "owner-only")).toMatchObject({
      ok: true,
    });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(PICTURE_CARD("kept", "space-image/kept"));
    expect(w.closed.has("image/space-new")).toBe(false);
    expect(w.open.get("image/pic")).toEqual(IMAGE);
  });

  test("a picture the space holds twice keeps its own key, whichever is listed first", async () => {
    const w = world();
    w.open.set(`card/${RKEY}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    w.closed.set("image/kept", IMAGE);
    w.closed.set("image/pic", IMAGE);
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "owner-only")).toMatchObject({
      ok: true,
    });
    expect(w.closed.get(`card/${RKEY}`)).toEqual(PICTURE_CARD("pic", "space-image/pic"));
  });

  test("a picture that cannot be read stops the move, and the card stays where it was", async () => {
    const w = world();
    w.open.set(`card/${RKEY}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    expect(await setCardVisibility(w.moves(NO_FILES), DID, RKEY, "repo-cid", "owner-only")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(w.open.has(`card/${RKEY}`)).toBe(true);
    expect(w.open.has("image/pic")).toBe(true);
    expect(w.closed.size).toBe(0);
  });

  test("made public, its picture gets a repo record and keeps its space copy", async () => {
    const w = world();
    w.open.set(`card/${RKEY}`, PICTURE_CARD("pic", "repo-image/pic"));
    w.open.set("image/pic", IMAGE);
    await setCardVisibility(w.moves(FILES), DID, RKEY, "repo-cid", "owner-only");
    await moveLoosePictures(w.moves({ read: async () => FILE_BYTES }), DID);
    const back: PictureFiles = {
      read: async (store) => (store === "private" ? FILE_BYTES : undefined),
    };
    expect(await setCardVisibility(w.moves(back), DID, RKEY, "space-cid", null)).toMatchObject({ ok: true });
    expect(w.open.get(`card/${RKEY}`)).toEqual(PICTURE_CARD("pic", "repo-image-cid"));
    expect(w.open.get("image/pic")).toEqual(IMAGE);
    expect(w.closed.get("image/pic")).toEqual(IMAGE);
  });

  test("made public, a picture replaced once the card was looked at is not copied either", async () => {
    const w = world("public");
    w.open.delete(`card/${RKEY}`);
    w.closed.set("page/self", { $type: "sh.unset.actor.page", cards: [{ uri: URI }], createdAt: NOW });
    w.closed.set(`card/${RKEY}`, PICTURE_CARD("pic", "space-image/pic"));
    w.closed.set("image/pic", IMAGE);
    const moves = w.moves({ read: async () => FILE_BYTES });
    const replaced = async () => {
      const space = moves.stores.private;
      const head = await space.latestCommit(DID);
      const record = { ...IMAGE, createdAt: NOW };
      const write = { op: "update", collection: "sh.unset.embed.image", rkey: "pic", record } as const;
      return head.ok && (await space.applyWrites(DID, [write], head.cid)).ok;
    };
    expect(await setCardVisibility({ ...moves, withdraw: replaced }, DID, RKEY, "space-cid", null)).toEqual({
      ok: false,
      reason: "two_versions",
    });
    expect([...w.open.keys()]).toEqual(["page/self"]);
    expect(w.closed.has(`card/${RKEY}`)).toBe(true);
  });

  test("a page that opens opens no card once its member's account is no longer active, however far the card has come", async () => {
    const w = world("public");
    w.open.delete(`card/${RKEY}`);
    w.open.set("page/self", { $type: "sh.unset.actor.page", cards: [], visibility: "public", createdAt: NOW });
    w.closed.set("page/self", { $type: "sh.unset.actor.page", cards: [{ uri: URI }], createdAt: NOW });
    w.closed.set(`card/${RKEY}`, PICTURE_CARD("pic", "space-image/pic"));
    w.closed.set("image/pic", IMAGE);
    let active = true;
    // It ends as the card's picture is read, after the question the move began with.
    const files: { read: PictureFiles["read"] } = {
      read: async () => {
        active = false;
        return FILE_BYTES;
      },
    };
    const move = () => rehomeCards(w.moves(files), DID, new Set(), async () => active);
    expect(await move()).toEqual({ unmoved: 0, moved: [], waiting: 1 });
    expect([...w.open.keys()]).toEqual(["page/self"]);
    expect(w.closed.has(`card/${RKEY}`)).toBe(true);
    // Active again, the next try opens it.
    files.read = async () => FILE_BYTES;
    active = true;
    expect(await move()).toEqual({ unmoved: 0, moved: [], waiting: 0 });
    expect(w.open.has(`card/${RKEY}`)).toBe(true);
  });
});
