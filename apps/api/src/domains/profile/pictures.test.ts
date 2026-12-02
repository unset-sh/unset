// pictures.ts: the member's library images from both stores with the cards that use them, and a delete that takes the
// picture out of every card before the record goes.
import { describe, expect, test } from "bun:test";
import type { CardRepo, ListedRecord } from "./card-repo.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { deletePicture, imageUris, listPictures, type Stores, withoutImage } from "./pictures.ts";

const DID = "did:plc:pictures" as Parameters<typeof listPictures>[1];
const uri = (rkey: string) => `at://${DID}/sh.unset.embed.image/${rkey}`;
const use = (rkey: string) => ({ image: { uri: uri(rkey), cid: `cid-${rkey}` }, alt: "" });
const image = (createdAt: string) => ({
  $type: "sh.unset.embed.image",
  image: {
    $type: "blob",
    ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
    mimeType: "image/webp",
    size: 10,
  },
  aspectRatio: { width: 4, height: 3 },
  createdAt,
});
const card = (content: unknown) => ({ $type: "sh.unset.card", content, createdAt: "2026-12-01T00:00:00.000Z" });

/** A store holding `images` and `cards` by rkey; its writes are recorded and swapped on a head that moves. */
function store(images: Record<string, unknown>, cards: Record<string, unknown>) {
  const written: { writes: readonly DocumentWrite[]; swap: string }[] = [];
  const listed = (records: Record<string, unknown>): ListedRecord[] =>
    Object.entries(records).map(([rkey, value]) => ({ rkey, cid: `cid-${rkey}`, value }));
  const repo = {
    latestCommit: async () => ({ ok: true, cid: "head" }),
    listRecords: async (_did: string, collection: string) => ({
      ok: true,
      records: listed(collection === "sh.unset.card" ? cards : images),
    }),
    applyWrites: async (_did: string, writes: readonly DocumentWrite[], swap: string) => {
      written.push({ writes, swap });
      return { ok: true, records: [] };
    },
  } as unknown as CardRepo;
  return { repo, written };
}

describe("imageUris and withoutImage", () => {
  test("find and drop a picture wherever a card holds it", () => {
    const projects = { $type: "sh.unset.card.projects", items: [{ title: "A", image: use("a") }, { title: "B" }] };
    expect([...imageUris(projects)]).toEqual([uri("a")]);
    expect(withoutImage(projects, uri("a"))).toEqual({
      $type: "sh.unset.card.projects",
      items: [{ title: "A" }, { title: "B" }],
    });
    const pictures = { $type: "sh.unset.card.pictures", images: [use("a"), use("b")] };
    expect(withoutImage(pictures, uri("a"))).toEqual({ $type: "sh.unset.card.pictures", images: [use("b")] });
  });

  test("a markdown card loses the picture from its text too", () => {
    const doc = {
      $type: "sh.unset.md.defs#document",
      text: `Before ![shore](${uri("a")}) after ![b](${uri("b")})`,
      images: [use("a"), use("b")],
    };
    expect(withoutImage(doc, uri("a"))).toEqual({
      $type: "sh.unset.md.defs#document",
      text: `Before  after ![b](${uri("b")})`,
      images: [use("b")],
    });
  });

  test("a text that still names the picture another way is refused", () => {
    const doc = {
      $type: "sh.unset.md.defs#document",
      text: `![shore][a]\n\n[a]: ${uri("a")}`,
      images: [use("a")],
    };
    expect(withoutImage(doc, uri("a"))).toBeUndefined();
  });
});

describe("listPictures", () => {
  test("lists both stores newest first, each with the cards that use it", async () => {
    const open = store(
      { a: image("2026-12-01T00:00:00.000Z"), broken: { nope: true } },
      {
        c1: card({ $type: "sh.unset.card.pictures", images: [use("a"), use("p")] }),
      },
    );
    const closed = store({ p: image("2026-12-02T00:00:00.000Z") }, {});
    const result = await listPictures({ public: open.repo, private: closed.repo }, DID);
    expect(result).toEqual({
      ok: true,
      pictures: [
        expect.objectContaining({
          store: "private",
          rkey: "p",
          uses: [{ store: "public", card: "c1", kind: "pictures" }],
        }),
        expect.objectContaining({ store: "public", rkey: "a", width: 4, height: 3, uses: [expect.anything()] }),
      ],
    });
  });

  test("a space the grant does not reach is empty; any other failure fails the listing", async () => {
    const open = store({ a: image("2026-12-01T00:00:00.000Z") }, {});
    const failing = (failure: string) => ({ listRecords: async () => ({ ok: false, failure }) }) as unknown as CardRepo;
    const listed = await listPictures({ public: open.repo, private: failing("scope_missing") }, DID);
    expect(listed.ok && listed.pictures.map((picture) => picture.rkey)).toEqual(["a"]);
    expect(await listPictures({ public: open.repo, private: failing("pds_unreachable") }, DID)).toEqual({
      ok: false,
      failure: "pds_unreachable",
    });
  });
});

describe("deletePicture", () => {
  test("updates every card that uses it, the other store first, then deletes the record with its store's cards", async () => {
    const open = store(
      { a: image("2026-12-01T00:00:00.000Z") },
      {
        c1: card({ $type: "sh.unset.card.article", title: "T", cover: use("a") }),
        c2: card({ $type: "sh.unset.card.pictures", images: [use("b")] }),
      },
    );
    const closed = store({}, { p1: card({ $type: "sh.unset.card.pictures", images: [use("a")] }) });
    const stores: Stores = { public: open.repo, private: closed.repo };
    expect(await deletePicture(stores, DID, "public", "a")).toEqual({ ok: true });
    expect(closed.written).toEqual([
      {
        swap: "head",
        writes: [
          {
            op: "update",
            collection: "sh.unset.card",
            rkey: "p1",
            record: card({ $type: "sh.unset.card.pictures", images: [] }),
          },
        ],
      },
    ]);
    expect(open.written).toEqual([
      {
        swap: "head",
        writes: [
          {
            op: "update",
            collection: "sh.unset.card",
            rkey: "c1",
            record: card({ $type: "sh.unset.card.article", title: "T" }),
          },
          { op: "delete", collection: "sh.unset.embed.image", rkey: "a" },
        ],
      },
    ]);
  });

  test("a picture its store does not hold is not_found, and nothing is written", async () => {
    const open = store({}, { c1: card({ $type: "sh.unset.card.pictures", images: [use("a")] }) });
    const closed = store({}, {});
    expect(await deletePicture({ public: open.repo, private: closed.repo }, DID, "public", "a")).toEqual({
      ok: false,
      code: "not_found",
    });
    expect([...open.written, ...closed.written]).toEqual([]);
  });

  test("a card whose text keeps the picture stops the delete before anything is written", async () => {
    const doc = { $type: "sh.unset.md.defs#document", text: `![x][a]\n\n[a]: ${uri("a")}`, images: [use("a")] };
    const open = store({ a: image("2026-12-01T00:00:00.000Z") }, { c1: card(doc) });
    const closed = store({}, {});
    expect(await deletePicture({ public: open.repo, private: closed.repo }, DID, "public", "a")).toEqual({
      ok: false,
      code: "card_kept",
      card: "c1",
    });
    expect(open.written).toEqual([]);
  });
});
