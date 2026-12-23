import { expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo, SpaceCardRepo } from "./card-repo.ts";
import { readOwnedStores } from "./owned-stores.ts";
import { CARD_COLLECTION } from "./public-page.ts";
import { PAGE_COLLECTION } from "./visibility.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

/** A member whose server takes `ms` for each answer, and whose space changes, with a card fewer there, at every read. */
function slowMember(ms: number) {
  let reads = 0;
  const answer = async <T>(value: T): Promise<T> => {
    reads += 1;
    await Bun.sleep(ms);
    return value;
  };
  let left = 9;
  let rev = 0;
  const stores = {
    public: { loadPage: () => answer({ ok: true, value: null }), listRecords: () => answer({ ok: true, records: [] }) },
    private: {
      asOne: <T>(work: () => Promise<T>) => work(),
      revision: () => answer({ ok: true, rev: String((rev += 1)) }),
      loadPage: () => {
        left -= 1;
        const uris = Array.from({ length: left }, (_, at) => ({ uri: `at://${DID}/${CARD_COLLECTION}/card${at}` }));
        return answer({ ok: true, value: { $type: PAGE_COLLECTION, visibility: "public", cards: uris } });
      },
      listRecords: () =>
        answer({
          ok: true,
          records: Array.from({ length: left }, (_, at) => ({ rkey: `card${at}`, cid: "bafycard", value: {} })),
        }),
    },
  };
  return {
    stores: { public: stores.public as unknown as CardRepo, private: stores.private as unknown as SpaceCardRepo },
    reads: () => reads,
  };
}

test("a server too slow for another read is given up on in time, and asked nothing more", async () => {
  const slow = slowMember(40);
  const began = performance.now();
  expect(await readOwnedStores(slow.stores, DID, async () => undefined, 100)).toBe("late");
  expect(performance.now() - began).toBeLessThan(200);
  await Bun.sleep(100);
  const asked = slow.reads();
  await Bun.sleep(200);
  expect(slow.reads()).toBe(asked);
});

test("a server that never answers is given up on in time", async () => {
  const { stores } = slowMember(60_000);
  expect(await readOwnedStores(stores, DID, async () => undefined, 50)).toBe("late");
});

test("a quick server gets five reads, then the member is asked to try again", async () => {
  const quick = slowMember(0);
  expect(await readOwnedStores(quick.stores, DID, async () => undefined, 5_000)).toBe("busy");
  // The space's revision before the first read and after each, and page and records of both stores in each.
  expect(quick.reads()).toBe(1 + 5 * 5);
});
