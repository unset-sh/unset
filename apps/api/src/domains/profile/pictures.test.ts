// pictures.ts: the member's pictures from both stores, one per file, with the cards that use them; a delete that takes
// the picture out of every card before its records go; and a new picture kept privately in the space.
import { describe, expect, test } from "bun:test";
import type { CardRepo, ListedRecord } from "../page/card-repo.ts";
import type { DocumentWrite } from "../page/page-commit.ts";
import { addPicture, deletePicture, imageUris, listPictures, type Stores, withoutImages } from "./pictures.ts";

const DID = "did:plc:pictures" as Parameters<typeof listPictures>[1];
const FILE_A = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const FILE_B = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const uri = (rkey: string) => `at://${DID}/sh.unset.embed.image/${rkey}`;
const use = (rkey: string) => ({ image: { uri: uri(rkey), cid: `cid-${rkey}` }, alt: "" });
const image = (createdAt: string, file = FILE_A) => ({
  $type: "sh.unset.embed.image",
  image: { $type: "blob", ref: { $link: file }, mimeType: "image/webp", size: 10 },
  aspectRatio: { width: 4, height: 3 },
  createdAt,
});
const card = (content: unknown) => ({ $type: "sh.unset.card", content, createdAt: "2026-12-01T00:00:00.000Z" });

/** A store holding `images` and `cards` by rkey; its writes are recorded and swapped on a head that does not move. */
function store(images: Record<string, unknown>, cards: Record<string, unknown>, extra: Partial<CardRepo> = {}) {
  const written: { writes: readonly DocumentWrite[]; swap: string }[] = [];
  const listed = (records: Record<string, unknown>): ListedRecord[] =>
    Object.entries(records).map(([rkey, value]) => ({ rkey, cid: `cid-${rkey}`, value }));
  const repo = {
    latestCommit: async () => ({ ok: true, cid: "head", rev: "rev" }),
    listRecords: async (_did: string, collection: string) => ({
      ok: true,
      records: listed(collection === "sh.unset.card" ? cards : images),
    }),
    applyWrites: async (_did: string, writes: readonly DocumentWrite[], swap: string) => {
      written.push({ writes, swap });
      return {
        ok: true,
        records: writes.flatMap((w) => (w.op === "delete" ? [] : [{ rkey: w.rkey, cid: "new-cid" }])),
      };
    },
    ...extra,
  } as unknown as CardRepo;
  return { repo, written };
}

describe("imageUris and withoutImages", () => {
  test("find and drop a picture wherever a card holds it", () => {
    const projects = { $type: "sh.unset.card.projects", items: [{ title: "A", image: use("a") }, { title: "B" }] };
    expect([...imageUris(projects)]).toEqual([uri("a")]);
    expect(withoutImages(projects, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.projects",
      items: [{ title: "A" }, { title: "B" }],
    });
    const pictures = { $type: "sh.unset.card.pictures", images: [use("a"), use("b")] };
    expect(withoutImages(pictures, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.card.pictures",
      images: [use("b")],
    });
  });

  test("a markdown card loses the picture from its text too", () => {
    const doc = {
      $type: "sh.unset.md.defs#document",
      text: `Before ![shore](${uri("a")}) after ![b](${uri("b")})`,
      images: [use("a"), use("b")],
    };
    expect(withoutImages(doc, new Set([uri("a")]))).toEqual({
      $type: "sh.unset.md.defs#document",
      text: `Before  after ![b](${uri("b")})`,
      images: [use("b")],
    });
  });

  test("a text that still names the picture another way is refused", () => {
    const doc = { $type: "sh.unset.md.defs#document", text: `![shore][a]\n\n[a]: ${uri("a")}`, images: [use("a")] };
    expect(withoutImages(doc, new Set([uri("a")]))).toBeUndefined();
  });
});

describe("listPictures", () => {
  test("one picture per file, newest first, with every record and the cards using any of them", async () => {
    const open = store(
      { a: image("2026-12-02T00:00:00.000Z"), b: image("2026-12-01T00:00:00.000Z", FILE_B), broken: { nope: 1 } },
      { c1: card({ $type: "sh.unset.card.pictures", images: [use("a")] }) },
    );
    // The private original of file A, copied into the repo when a public card used it.
    const closed = store({ p: image("2026-11-30T00:00:00.000Z") }, {});
    expect(await listPictures({ public: open.repo, private: closed.repo }, DID)).toEqual({
      ok: true,
      pictures: [
        {
          file: FILE_B,
          width: 4,
          height: 3,
          createdAt: "2026-12-01T00:00:00.000Z",
          records: [{ store: "public", rkey: "b", cid: "cid-b" }],
          uses: [],
        },
        {
          file: FILE_A,
          width: 4,
          height: 3,
          createdAt: "2026-11-30T00:00:00.000Z",
          records: [
            { store: "private", rkey: "p", cid: "cid-p" },
            { store: "public", rkey: "a", cid: "cid-a" },
          ],
          uses: [{ store: "public", card: "c1", kind: "pictures" }],
        },
      ],
    });
  });

  test("a space the grant does not reach is empty; any other failure fails the listing", async () => {
    const open = store({ a: image("2026-12-01T00:00:00.000Z") }, {});
    const failing = (failure: string) => ({ listRecords: async () => ({ ok: false, failure }) }) as unknown as CardRepo;
    const listed = await listPictures({ public: open.repo, private: failing("scope_missing") }, DID);
    expect(listed.ok && listed.pictures.map((picture) => picture.records[0]?.rkey)).toEqual(["a"]);
    expect(await listPictures({ public: open.repo, private: failing("pds_unreachable") }, DID)).toEqual({
      ok: false,
      failure: "pds_unreachable",
    });
  });
});

describe("deletePicture", () => {
  const pictureText = (text: string) => ({
    ...card({ $type: "sh.unset.md.defs#document", text, images: [use("a")] }),
  });
  const timed = async (texts: readonly string[]) => {
    const cards = Object.fromEntries(texts.map((text, index) => [`t${index}`, pictureText(text)]));
    const records = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => [index === 0 ? "a" : `a${index}`, image("2026-12-01T00:00:00.000Z")]),
    );
    const stores: Stores = { public: store(records, cards).repo, private: store({}, {}).repo };
    const began = performance.now();
    const answer = await deletePicture(stores, DID, FILE_A);
    return { answer, took: performance.now() - began };
  };

  test("takes no longer for a text of brackets than for any other text of its length", async () => {
    for (const unit of ["![", "![a](", "](", `![a](${uri("a")} "`, `](${uri("a")})`]) {
      const { answer, took } = await timed(Array.from({ length: 10 }, () => unit.repeat(60_000 / unit.length)));
      expect(answer, unit).toEqual({ ok: true, gone: { rev: "rev", others: new Map() } });
      expect(took, unit).toBeLessThan(1000);
    }
  });

  test("keeps a card whose text is longer than a card may hold, and says so at once", async () => {
    const { answer, took } = await timed(["![".repeat(80_000)]);
    expect(answer).toEqual({ ok: false, code: "card_kept", card: "t0" });
    expect(took).toBeLessThan(500);
  });

  test("takes the file out of every card in both stores and deletes each record of it", async () => {
    const open = store(
      { a: image("2026-12-01T00:00:00.000Z"), b: image("2026-12-01T00:00:00.000Z", FILE_B) },
      {
        c1: card({ $type: "sh.unset.card.article", title: "T", cover: use("a") }),
        c2: card({ $type: "sh.unset.card.pictures", images: [use("b")] }),
      },
    );
    const closed = store(
      { p: image("2026-11-30T00:00:00.000Z") },
      { p1: card({ $type: "sh.unset.card.pictures", images: [use("p"), use("b")] }) },
    );
    const stores: Stores = { public: open.repo, private: closed.repo };
    expect(await deletePicture(stores, DID, FILE_A)).toEqual({
      ok: true,
      gone: { rev: "rev", others: new Map([["b", "cid-b"]]) },
    });
    expect(closed.written).toEqual([
      {
        swap: "head",
        writes: [
          {
            op: "update",
            collection: "sh.unset.card",
            rkey: "p1",
            record: card({ $type: "sh.unset.card.pictures", images: [use("b")] }),
          },
          { op: "delete", collection: "sh.unset.embed.image", rkey: "p" },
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

  test("a file no store holds is not_found, and nothing is written", async () => {
    const open = store({}, { c1: card({ $type: "sh.unset.card.pictures", images: [use("a")] }) });
    const closed = store({}, {});
    expect(await deletePicture({ public: open.repo, private: closed.repo }, DID, FILE_A)).toEqual({
      ok: false,
      code: "not_found",
      gone: { rev: "rev", others: new Map() },
    });
    expect([...open.written, ...closed.written]).toEqual([]);
  });

  test("a card whose text keeps the picture stops the delete before anything is written", async () => {
    const doc = { $type: "sh.unset.md.defs#document", text: `![x][a]\n\n[a]: ${uri("a")}`, images: [use("a")] };
    const open = store({ a: image("2026-12-01T00:00:00.000Z") }, { c1: card(doc) });
    const closed = store({}, {});
    expect(await deletePicture({ public: open.repo, private: closed.repo }, DID, FILE_A)).toEqual({
      ok: false,
      code: "card_kept",
      card: "c1",
    });
    expect([...open.written, ...closed.written]).toEqual([]);
  });
});

describe("addPicture", () => {
  const draft = { webp: new Uint8Array([1]), width: 4, height: 3 };
  const drafts = { draft: async (_did: string, id: string) => (id === "d1" ? draft : undefined) };
  const uploads = (file: string): Partial<CardRepo> => ({
    uploadPicture: async () => ({
      ok: true,
      file: { $type: "blob", ref: { $link: file }, mimeType: "image/webp", size: 10 },
    }),
    allocateRkey: () => "3jzfcijpj2z2a",
  });

  test("keeps a new file as one record in the space", async () => {
    const space = store({}, {}, uploads(FILE_B));
    expect(await addPicture(space.repo, drafts, DID, "d1", "2026-12-02T00:00:00.000Z")).toEqual({
      ok: true,
      record: { rkey: "3jzfcijpj2z2a", cid: "new-cid" },
    });
    expect(space.written).toEqual([
      {
        swap: "head",
        writes: [
          {
            op: "create",
            collection: "sh.unset.embed.image",
            rkey: "3jzfcijpj2z2a",
            record: image("2026-12-02T00:00:00.000Z", FILE_B),
          },
        ],
      },
    ]);
  });

  test("a file already there is answered as it is, and an unknown draft is missing", async () => {
    const space = store({ p: image("2026-11-30T00:00:00.000Z") }, {}, uploads(FILE_A));
    expect(await addPicture(space.repo, drafts, DID, "d1", "2026-12-02T00:00:00.000Z")).toEqual({
      ok: true,
      record: { rkey: "p", cid: "cid-p" },
    });
    expect(await addPicture(space.repo, drafts, DID, "gone", "2026-12-02T00:00:00.000Z")).toEqual({
      ok: false,
      code: "image_draft_missing",
    });
    expect(space.written).toEqual([]);
  });
});
