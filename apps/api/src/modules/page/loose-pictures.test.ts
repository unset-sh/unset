import { describe, expect, test } from "bun:test";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../../shared/documents/page-commit.ts";
import type { Did } from "../../shared/identity/index.ts";
import { moveLoosePictures } from "./loose-pictures.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const FILE = "bafkreibjfgx2gprinfvicegelk5kosd6y2frmqpqzwqkg7usac74l3t2v4";
const IMAGE = "sh.unset.embed.image";
const uri = (rkey: string) => `at://${DID}/${IMAGE}/${rkey}`;
const blob = { $type: "blob", ref: { $link: FILE }, mimeType: "image/webp", size: 4 };
const picture = (rkey: string): ListedRecord => ({
  rkey,
  cid: CID,
  value: {
    $type: IMAGE,
    image: blob,
    aspectRatio: { width: 4, height: 3 },
    createdAt: "2026-11-25T15:00:00.000Z",
  },
});
const card = (rkey: string, image: string, cid = CID): ListedRecord => ({
  rkey,
  cid: CID,
  value: { content: { $type: "sh.unset.card.pictures", images: [{ image: { uri: uri(image), cid }, alt: "" }] } },
});

type Held = { readonly images?: readonly ListedRecord[]; readonly cards?: readonly ListedRecord[] };
function store({ images = [], cards = [] }: Held) {
  const commits: (readonly DocumentWrite[])[] = [];
  let keys = 0;
  const repo = {
    latestCommit: async () => ({ ok: true, cid: "head" }),
    listRecords: async (_did: Did, collection: string) => ({
      ok: true,
      records: collection === IMAGE ? images : cards,
    }),
    allocateRkey: () => `copy${(keys += 1)}`,
    recordCid: async () => "copied",
    uploadPicture: async () => ({ ok: true, file: blob }),
    applyWrites: async (_did: Did, writes: readonly DocumentWrite[]) => {
      commits.push(writes);
      return { ok: true, records: [] };
    },
  } as unknown as CardRepo;
  return { repo, commits };
}
const move = (
  open: Held,
  closed: Held,
  bytes: Uint8Array | "not now" | null = new Uint8Array(4),
  now?: () => number,
) => {
  const [repo, space] = [store(open), store(closed)];
  const files = { read: async () => (bytes === "not now" ? undefined : bytes) };
  const narrowings = { of: async () => [] };
  return moveLoosePictures({ stores: { public: repo.repo, private: space.repo }, files, narrowings }, DID, now).then(
    (done) => ({
      done,
      repo: repo.commits,
      space: space.commits,
    }),
  );
};
const gone = (rkey: string): DocumentWrite => ({ op: "delete", collection: IMAGE, rkey });

describe("moveLoosePictures", () => {
  test("copies once what is loose and deletes it, and makes no second copy of a file the space has", async () => {
    const first = await move({ images: [picture("a"), picture("b")] }, {});
    expect(first).toMatchObject({ done: true, repo: [[gone("a"), gone("b")]], space: [[{ op: "create" }]] });
    expect(first.space[0]).toHaveLength(1);
    expect(await move({ images: [picture("a")] }, { images: [picture("kept")] })).toEqual({
      done: true,
      repo: [[gone("a")]],
      space: [],
    });
  });

  test("a private card that names the public record names the kept one after it, unless it means another version", async () => {
    const mine = { images: [picture("kept")], cards: [card("mine", "a"), card("older", "a", FILE)] };
    const { space } = await move({ images: [picture("a")] }, mine);
    expect(space).toMatchObject([
      [{ op: "update", rkey: "mine", record: { content: { images: [{ image: { uri: uri("kept") } }] } } }],
    ]);
    expect(space[0]).toHaveLength(1);
  });

  test("leaves a picture whose file cannot be read now for another try, and one with no file where it is", async () => {
    expect(await move({ images: [picture("a")] }, {}, "not now")).toEqual({ done: false, repo: [], space: [] });
    expect(await move({ images: [picture("a")] }, {}, null)).toEqual({ done: true, repo: [], space: [] });
  });

  test("stops beginning copies after a while, and takes only what it copied", async () => {
    let time = 0;
    const slow = () => (time += 3_000);
    const ended = await move({ images: [picture("a"), picture("b"), picture("c")] }, {}, new Uint8Array(4), slow);
    expect(ended).toMatchObject({ done: false, repo: [[gone("a")]] });
  });

  test("writes nothing when every picture is on a public card", async () => {
    expect(await move({ images: [picture("a")], cards: [card("open", "a")] }, {})).toEqual({
      done: true,
      repo: [],
      space: [],
    });
  });
});
