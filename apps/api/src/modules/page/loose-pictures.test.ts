import { describe, expect, test } from "bun:test";
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../../shared/documents/page-commit.ts";
import type { Did } from "../../shared/identity/index.ts";
import { loosePictures, moveLoosePictures } from "./loose-pictures.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const FILE = "bafkreibjfgx2gprinfvicegelk5kosd6y2frmqpqzwqkg7usac74l3t2v4";
const OTHER_FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const IMAGE = "sh.unset.embed.image";
const CARD = "sh.unset.card";
const uri = (rkey: string) => `at://${DID}/${IMAGE}/${rkey}`;
const blob = { $type: "blob", ref: { $link: FILE }, mimeType: "image/webp", size: 4 } as const;
const picture = (rkey: string, file = FILE): ListedRecord => ({
  rkey,
  cid: CID,
  value: {
    $type: IMAGE,
    image: { ...blob, ref: { $link: file } },
    aspectRatio: { width: 4, height: 3 },
    createdAt: "2026-11-25T15:00:00.000Z",
  },
});
const card = (rkey: string, image: string, cid = CID, alt = ""): ListedRecord => ({
  rkey,
  cid: CID,
  value: { content: { $type: "sh.unset.card.pictures", images: [{ image: { uri: uri(image), cid }, alt }] } },
});

type Held = { readonly images?: readonly ListedRecord[]; readonly cards?: readonly ListedRecord[] };
/** A store as a PDS keeps it: a commit is refused unless it names the head, and each one moves it. */
function store({ images = [], cards = [] }: Held) {
  const records = new Map<string, ListedRecord>([
    ...images.map((each) => [`${IMAGE}/${each.rkey}`, each] as const),
    ...cards.map((each) => [`${CARD}/${each.rkey}`, each] as const),
  ]);
  const commits: (readonly DocumentWrite[])[] = [];
  let [keys, head] = [0, 0];
  const meets: { commit?: () => void } = {};
  const put = (path: string, value: unknown) => {
    head += 1;
    records.set(path, { rkey: path.split("/")[1] as string, cid: CID, value });
  };
  const repo: Pick<
    CardRepo,
    "latestCommit" | "listRecords" | "allocateRkey" | "recordCid" | "uploadPicture" | "applyWrites"
  > = {
    latestCommit: async () => ({ ok: true, cid: String(head) }),
    listRecords: async (_did, collection) => ({
      ok: true,
      records: [...records].flatMap(([path, record]) => (path.startsWith(`${collection}/`) ? [record] : [])),
    }),
    allocateRkey: () => `copy${(keys += 1)}`,
    recordCid: async () => CID,
    uploadPicture: async () => ({ ok: true, file: blob }),
    applyWrites: async (_did, writes, swap) => {
      if (swap !== String(head)) return { ok: false, failure: "conflict" };
      commits.push(writes);
      for (const write of writes) {
        const path = `${write.collection}/${write.rkey}`;
        if (write.op === "delete") records.delete(path);
        else put(path, write.record);
      }
      head += 1;
      meets.commit?.();
      return { ok: true, records: [] };
    },
  };
  return { repo: repo as CardRepo, commits, records, put, meets };
}

type Bytes = Uint8Array | "unfit" | undefined;
const all: Bytes = new Uint8Array(4);
async function move(
  open: Held,
  closed: Held,
  {
    read = () => all,
    known = [],
    now = () => 0,
    meet,
  }: {
    readonly read?: (store: "public" | "private", rkey: string) => Bytes;
    readonly known?: readonly string[];
    /** Left out, no time passes. */
    readonly now?: () => number;
    readonly meet?: (stores: Record<"repo" | "space", ReturnType<typeof store>>) => void;
  } = {},
) {
  const [repo, space] = [store(open), store(closed)];
  meet?.({ repo, space });
  const files = { read: async (from: "public" | "private", _did: Did, rkey: string) => read(from, rkey) };
  const ended = await moveLoosePictures(
    { stores: { public: repo.repo, private: space.repo }, files, narrowings: { of: async () => [] } },
    DID,
    known,
    now,
  );
  return { ended, repo: repo.commits, space: space.commits, kept: space.records };
}
const gone = (rkey: string): DocumentWrite => ({ op: "delete", collection: IMAGE, rkey });
const DONE = { ended: "done", unproven: 0, stays: 0, unfit: [], unread: [] } as const;
const many = (count: number) => Array.from({ length: count }, (_, at) => `p${String(at).padStart(3, "0")}`);

describe("moveLoosePictures", () => {
  test("keeps what is loose under its own key and deletes it, and makes no second copy at that key", async () => {
    const own = { op: "create", collection: IMAGE, rkey: "a" };
    expect(await move({ images: [picture("a"), picture("b")] }, {})).toMatchObject({
      ended: DONE,
      repo: [[gone("a"), gone("b")]],
      space: [[own, { ...own, rkey: "b" }]],
    });
    expect(await move({ images: [picture("a")] }, { images: [picture("a")] })).toMatchObject({
      ended: DONE,
      repo: [[gone("a")]],
      space: [],
    });
  });

  test("a private card that names the public record names the kept one after it, unless it means another version", async () => {
    // Another picture has the key in the space, so the copy gets a new one.
    const mine = { images: [picture("a", OTHER_FILE)], cards: [card("mine", "a"), card("older", "a", FILE)] };
    const { space, repo } = await move({ images: [picture("a")] }, mine);
    expect(space).toMatchObject([
      [{ op: "create", rkey: "copy1" }],
      [{ op: "update", rkey: "mine", record: { content: { images: [{ image: { uri: uri("copy1") } }] } } }],
    ]);
    expect(space[1]).toHaveLength(1);
    expect(repo).toEqual([[gone("a")]]);
  });

  test("leaves what cannot be read in either store, and moves the others", async () => {
    const both = { images: [picture("a"), picture("b")] };
    for (const from of ["public", "private"] as const) {
      const read = (at: string, rkey: string) => (at === from && rkey === "a" ? undefined : all);
      const ended = await move(both, {}, { read });
      expect(ended).toMatchObject({ ended: { ended: "later", unproven: 1 }, repo: [[gone("b")]] });
    }
  });

  test("sends the file again when the space has the record without it, and only then lets the public one go", async () => {
    const both = [{ images: [picture("a")] }, { images: [picture("a")] }] as const;
    for (const mended of [true, false]) {
      let tries = 0;
      const read = (at: string) => (at === "public" || (mended && (tries += 1) > 1) ? all : undefined);
      expect(await move(...both, { read })).toMatchObject(
        mended ? { ended: DONE, repo: [[gone("a")]] } : { ended: { ended: "later", unproven: 1 }, repo: [] },
      );
    }
  });

  test("goes by what a card shows, at that version, and by any address at all in a kind of card it does not know", async () => {
    const said = (type: string, text: string, cid?: string): ListedRecord => ({
      rkey: "said",
      cid: CID,
      value: {
        $type: CARD,
        content: {
          $type: type,
          text,
          ...(cid === undefined ? {} : { images: [{ image: { uri: uri("a"), cid }, alt: "" }] }),
        },
        createdAt: "2026-11-25T15:00:00.000Z",
      },
    });
    const theirs = uri("a").replace(DID, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb");
    const with_ = (card: ListedRecord) => move({ images: [picture("a")], cards: [card] }, {});
    const words = "sh.unset.md.defs#document";
    expect((await with_(said(words, `See ${theirs}`))).repo).toEqual([[gone("a")]]);
    expect((await with_(said(words, `See ${uri("ab")}`))).repo).toEqual([[gone("a")]]);
    expect((await with_(said(words, `See ${uri("a")} and \`![x](${uri("a")})\``))).repo).toEqual([[gone("a")]]);
    expect((await with_(said(words, `![x](${uri("a")})`, CID))).repo).toEqual([]);
    // Another picture has the address by now, or the words no longer show it.
    expect((await with_(said(words, `![x](${uri("a")})`, FILE))).repo).toEqual([[gone("a")]]);
    expect((await with_(said(words, "no picture", CID))).repo).toEqual([[gone("a")]]);
    // One the card's kind is known for, and that is broken, is not known.
    expect((await with_(said(words, `![x](${uri("a")})`))).repo).toEqual([]);
  });

  describe("a card of a kind it does not know", () => {
    const unknown = (content: Record<string, unknown>): ListedRecord => ({
      rkey: "odd",
      cid: CID,
      value: { $type: CARD, content: { $type: "com.example.card", ...content }, createdAt: "2026-11-25T15:00:00.000Z" },
    });
    const beside = async (content: Record<string, unknown>) => {
      const open = { images: [picture("a")], cards: [unknown(content)] };
      const { ended, repo } = await move(open, {});
      const stores = { public: store(open).repo };
      return { ended, repo, told: await loosePictures({ stores, narrowings: { of: async () => [] } }, DID) };
    };
    const STAYS = {
      ended: { ended: "later" as const, unproven: 1, stays: 0, unfit: [], unread: [] },
      repo: [],
      told: { moves: true },
    };

    test("shows the version of a picture it names, wherever it stands", async () => {
      const use = { image: { uri: uri("a"), cid: CID } };
      expect(await beside({ hero: { deep: [use] } })).toEqual({
        ended: DONE,
        repo: [],
        told: { moves: false },
      });
    });

    test.each([
      ["the address alone", { text: `See ${uri("a")}` }],
      ["another version of it", { hero: { image: { uri: uri("a"), cid: FILE } } }],
      ["an address that names no account", { text: `at://ada.example/${IMAGE}/a` }],
      ["an address that is not whole", { text: `/${IMAGE}/a` }],
      ["an account written in a way none is", { text: `at://DID:PLC:bbbbbbbbbbbbbbbbbbbbbbbb/${IMAGE}/a` }],
      ["another account's and the key alone", { text: `at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/${IMAGE}/a /${IMAGE}/a` }],
    ])("keeps a picture for %s, and says that it stays", async (_what, content) => {
      expect(await beside(content)).toEqual(STAYS);
    });

    test("does not keep one for another account's picture with the same key", async () => {
      for (const other of ["did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", "did:web:pictures.social"])
        expect(await beside({ text: `See at://${other}/${IMAGE}/a` })).toEqual({
          ended: DONE,
          repo: [[gone("a")]],
          told: { moves: true },
        });
    });
  });

  test("leaves one whose file turns out unfit, in either store's list, moves the others, and knows it from then on", async () => {
    const images = [picture("a", OTHER_FILE), picture("b")];
    const told = (unfit: readonly string[], unread: readonly string[] = []) =>
      loosePictures({ stores: { public: store({ images }).repo }, narrowings: { of: async () => [] } }, DID, {
        unfit,
        unread,
      });
    const read = (at: string, rkey: string) => (rkey !== "a" ? all : at === "public" ? "unfit" : undefined);
    const ended = { ended: "later", unproven: 0, stays: 1, unfit: [OTHER_FILE], unread: [] };
    expect(await move({ images }, {}, { read })).toMatchObject({ ended, repo: [[gone("b")]] });
    // The space has a record of it, whose file no more is one.
    expect(await move({ images }, { images }, { read })).toMatchObject({ ended, repo: [[gone("b")]] });
    expect(await told([])).toEqual({ moves: true });
    expect(await told([OTHER_FILE])).toEqual({ moves: true, stays: "listed" });
    expect(await told([OTHER_FILE, FILE])).toEqual({ moves: false, stays: "listed" });
    // Not read by the last try, it is still what was last seen of it, and is tried again.
    expect(await told([OTHER_FILE, FILE], [FILE])).toEqual({ moves: false, stays: "listed", retried: true });
    expect(await told([OTHER_FILE], ["bafygone"])).toEqual({ moves: true, stays: "listed" });
  });

  test("reads one that was unfit again at each try, and keeps it once its server gives the right file", async () => {
    const images = [picture("a")];
    expect(await move({ images }, {}, { known: [FILE] })).toMatchObject({ ended: DONE, repo: [[gone("a")]] });
    // Not read this time, it stays among them; one that is no longer here does not.
    const away = await move({ images }, {}, { known: [FILE, OTHER_FILE], read: () => undefined });
    expect(away.ended).toEqual({ ended: "later", unproven: 1, stays: 0, unfit: [FILE], unread: [FILE] });
  });

  test("leaves a picture unset cannot keep, moves the others, and tells the two apart", async () => {
    const { value } = picture("a") as { value: Record<string, unknown> };
    const large = { ...value, image: { ...blob, size: LARGEST_PICTURE_BYTES + 1 } };
    for (const kept of [large, { $type: IMAGE, image: blob }]) {
      const stays = { rkey: "a", cid: CID, value: kept };
      const told = (images: readonly ListedRecord[], cards: readonly ListedRecord[] = [], unfit: string[] = []) =>
        loosePictures({ stores: { public: store({ images, cards }).repo }, narrowings: { of: async () => [] } }, DID, {
          unfit,
          unread: [],
        });
      const ended = { ended: "later", unproven: 0, stays: 1 };
      expect(await move({ images: [stays] }, {})).toMatchObject({ ended, repo: [], space: [] });
      expect(await move({ images: [stays, picture("b")] }, {})).toMatchObject({ ended, repo: [[gone("b")]] });
      expect(await told([stays])).toEqual({ moves: false, stays: "unlisted" });
      expect(await told([stays, picture("b")])).toEqual({ moves: true, stays: "unlisted" });
      expect(await told([stays, picture("b")], [], [FILE])).toEqual({ moves: false, stays: "both" });
      const shown = [card("open", "a")];
      expect(await move({ images: [stays], cards: shown }, {})).toMatchObject({ ended: DONE, repo: [] });
      expect(await told([stays], shown)).toEqual({ moves: false });
    }
  });

  test("deletes nothing while a public card cannot be read", async () => {
    const cards = [{ rkey: "odd", cid: CID, value: undefined }];
    expect(await move({ images: [picture("a")], cards }, {})).toMatchObject({ ended: { ended: "later" }, repo: [] });
  });

  test("one picture gets its turn however long the listings took, and no more begin after a while", async () => {
    let time = 0;
    const slow = () => (time += 6_000);
    const images = [picture("a"), picture("b"), picture("c")];
    expect(await move({ images }, {}, { now: slow })).toMatchObject({
      ended: { ended: "later", unproven: 0 },
      repo: [[gone("a")]],
    });
  });

  test("one that has to stay does not use up the turn of the first that can go", async () => {
    // Its copy has another key, and the card that names it shows that copy too, so naming the copy would show it twice.
    const images = ["a", "z"].map((rkey) => ({ image: { uri: uri(rkey), cid: CID }, alt: "" }));
    const both = { rkey: "mine", cid: CID, value: { content: { $type: "sh.unset.card.pictures", images } } };
    const space = { images: [picture("a", OTHER_FILE), picture("z"), picture("b")], cards: [both] };
    let calls = 0;
    const slow = () => (calls++ === 0 ? 0 : 60_000);
    expect(await move({ images: [picture("a"), picture("b")] }, space, { now: slow })).toMatchObject({
      ended: { ended: "later", unproven: 1 },
      repo: [[gone("b")]],
      space: [],
    });
  });

  test("works each batch out from the space as it is then, so another app's words stay", async () => {
    const keys = many(150);
    const images = keys.map((rkey) => picture(rkey));
    const cards = keys.map((rkey) => card(rkey, rkey, CID, "first words"));
    // The last one a batch of 100 leaves for the batch after it.
    const [at, key] = [`${CARD}/${keys[99]}`, keys[99] as string];
    const { kept } = await move(
      { images },
      { images: keys.map((rkey) => picture(rkey, OTHER_FILE)), cards },
      {
        meet: ({ space }) => {
          let commits = 0;
          // After the first batch that changes a card.
          space.meets.commit = () => {
            if (space.commits.at(-1)?.some((write) => write.collection === CARD) && (commits += 1) === 1)
              space.put(at, card(key, key, CID, "newer words").value);
          };
        },
      },
    );
    expect(JSON.stringify(kept.get(at)?.value)).toContain("newer words");
  });

  test("writes nothing when every picture is on a public card", async () => {
    expect(await move({ images: [picture("a")], cards: [card("open", "a")] }, {})).toMatchObject({
      ended: DONE,
      repo: [],
      space: [],
    });
  });
});
