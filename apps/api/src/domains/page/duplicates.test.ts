// The count of cards left in both of a member's stores (duplicates.ts), over the PDS's listings.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import { countDuplicates } from "./duplicates.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";

const did = (letter: string) => `did:plc:${letter.repeat(24)}` as Did;
const IMAGE_COLLECTION = "sh.unset.embed.image";

type Records = Readonly<Record<string, readonly ListedRecord[]>>;
/** A PDS holding `records` by member and collection; it answers for no other member, and takes no write. */
const listing = (records: Readonly<Record<string, Records>>) =>
  ({
    listRecords: async (owner: Did, collection: string) =>
      owner in records
        ? { ok: true, records: records[owner]?.[collection] ?? [] }
        : { ok: false, failure: "session_ended" },
  }) as unknown as CardRepo;

const text = (rkey: string, words: string): ListedRecord => ({
  rkey,
  cid: `cid-${words}`,
  value: { $type: CARD_COLLECTION, content: { $type: "sh.unset.md.defs#document", text: words } },
});
const file = {
  $type: "blob",
  ref: { $link: "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy" },
  mimeType: "image/webp",
  size: 3,
};
const image = (rkey: string): ListedRecord => ({
  rkey,
  cid: `cid-${rkey}`,
  value: {
    $type: IMAGE_COLLECTION,
    image: file,
    aspectRatio: { width: 4, height: 3 },
    createdAt: "2026-12-01T12:00:00Z",
  },
});
const pictures = (owner: Did, picture: string): ListedRecord => ({
  rkey: "pictures",
  cid: `cid-pictures-${picture}`,
  value: {
    $type: CARD_COLLECTION,
    content: {
      $type: "sh.unset.card.pictures",
      images: [
        { image: { uri: `at://${owner}/${IMAGE_COLLECTION}/${picture}`, cid: `cid-${picture}` }, alt: "A coast" },
      ],
    },
  },
});

test("counts each member's cards that are in both stores, apart by whether the copies match", async () => {
  const [both, clean, gone] = [did("a"), did("b"), did("c")];
  const counted = await countDuplicates(
    {
      public: listing({
        [both]: {
          [CARD_COLLECTION]: [
            text("same", "One"),
            text("changed", "Two"),
            text("only", "Three"),
            pictures(both, "open"),
          ],
          [IMAGE_COLLECTION]: [image("open")],
        },
        [clean]: { [CARD_COLLECTION]: [text("here", "Four")] },
        [gone]: {},
      }),
      private: listing({
        [both]: {
          // The private copy names the private record of the same picture, as a move leaves it.
          [CARD_COLLECTION]: [text("same", "One"), text("changed", "Two, edited"), pictures(both, "closed")],
          [IMAGE_COLLECTION]: [image("closed")],
        },
        [clean]: { [CARD_COLLECTION]: [text("there", "Four")] },
      }),
    },
    [both, clean, gone],
  );
  expect(counted).toEqual({ members: 3, unreadable: 1, membersWithDuplicates: 1, same: 2, different: 1 });
});

test("the command counts nobody it was not asked about", async () => {
  for (const args of [[], ["alex.example.com"], ["--all", "did:plc:x"]]) {
    const command = Bun.spawn(["bun", "src/count-duplicates.ts", ...args], {
      cwd: `${import.meta.dir}/../../..`,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await new Response(command.stderr).text()).toContain("usage:");
    expect(await new Response(command.stdout).text()).toBe("");
    expect(await command.exited).toBe(2);
  }
});
