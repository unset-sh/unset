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

/** What one read of both stores finds: the space's revision before it, and by store the cards its page names and those it holds. */
type Step = {
  readonly rev: string;
  readonly open?: readonly string[];
  readonly closed?: readonly string[];
  readonly held?: readonly string[];
};

/** A member whose stores answer each read of both with the next of `steps`, and the last one from then on. */
function scripted(steps: readonly Step[]) {
  let asked = 0;
  const step = () => steps[Math.min(asked, steps.length) - 1] as Step;
  const store = (side: "open" | "closed") => {
    const names = () => step()[side] ?? [];
    return {
      loadPage: async () => ({
        ok: true,
        value: { cards: names().map((rkey) => ({ uri: `at://${DID}/${CARD_COLLECTION}/${rkey}` })) },
      }),
      listRecords: async () => ({
        ok: true,
        records: names()
          .filter((rkey) => step().held?.includes(rkey) !== false)
          .map((rkey) => ({ rkey, cid: "bafycard", value: {} })),
      }),
    };
  };
  const space = {
    ...store("closed"),
    asOne: <T>(work: () => Promise<T>) => work(),
    // Asked before each read, so it begins the next one.
    revision: async () => {
      asked += 1;
      return { ok: true, rev: step().rev };
    },
  };
  return { public: store("open") as unknown as CardRepo, private: space as unknown as SpaceCardRepo };
}

/** The cards a read of `steps` gives, of both stores, or why it gives none. */
async function cardsOf(steps: readonly Step[]) {
  const read = await readOwnedStores(scripted(steps), DID, async () => undefined);
  if (typeof read === "string") return read;
  if (!read.public.ok || !read.private.ok) return "failed";
  return [...read.public.records.keys(), ...read.private.records.keys()].toSorted();
}

test("a card that two reads missed, as it moved there and back, is in the answer", async () => {
  for (const other of [[], ["other"]]) {
    const short = { closed: other };
    const steps = [
      { rev: "1", ...short },
      { rev: "2", ...short },
      { rev: "3", closed: ["moving", ...other] },
    ];
    expect(await cardsOf(steps)).toEqual(["moving", ...other]);
  }
});

test("a named card that one steady read misses is looked for once more", async () => {
  const [missed, there] = [
    { rev: "1", open: ["a", "b"], held: ["a"] },
    { rev: "1", open: ["a", "b"] },
  ];
  expect(await cardsOf([missed, there])).toEqual(["a", "b"]);
  expect(await cardsOf([missed])).toEqual(["a"]);
});
