// The member's cards in both places at once: their repo and their personal space. A move writes the card where it goes
// before it deletes it where it was, so two reads side by side can find it in neither.
import { within } from "../../utils/within.ts";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "../store-failure.ts";
import type { CardRepo, ListedRecord, SpaceCardRepo } from "./card-repo.ts";
import { CARD_COLLECTION, cardRefs } from "./public-page.ts";

/** One store's page and the card records it holds, by record key. */
export type StoreRead =
  | { readonly ok: true; readonly page: unknown; readonly records: ReadonlyMap<string, ListedRecord> }
  | { readonly ok: false; readonly reason: StoreFailure };

export type OwnedStoresRead<T> = { readonly public: StoreRead; readonly private: StoreRead; readonly beside: T };

/** How often both stores are read before the member is told to ask again. */
const LIST_READS = 5;
/** How long all of it may take: as one call to a member's server, and well inside the 30 s web gives a page. */
const LIST_MS = 15_000;

/** Page and records side by side. */
async function readStore(repo: CardRepo, did: Did): Promise<StoreRead> {
  const [page, listed] = await Promise.all([repo.loadPage(did), repo.listRecords(did, CARD_COLLECTION)]);
  if (!page.ok) return { ok: false, reason: page.failure };
  if (!listed.ok) return { ok: false, reason: listed.failure };
  return { ok: true, page: page.value, records: new Map(listed.records.map((record) => [record.rkey, record])) };
}

/**
 * Both stores, and what `beside` reads with them, with no card missing because it was on its way between the two. Every
 * move commits to the space, so when the space's revision is as it was and each page's cards are there, nothing moved.
 * Otherwise both are read again until a read has every card the one before it had: a card that one read missed had
 * moved, and the next finds it. `busy` when no read could tell, `late` when the member's server took too long.
 */
export async function readOwnedStores<T>(
  stores: { readonly public: CardRepo; readonly private: SpaceCardRepo },
  did: Did,
  beside: () => Promise<T>,
  ms = LIST_MS,
): Promise<OwnedStoresRead<T> | "busy" | "late"> {
  const ends = performance.now() + ms;
  const settled = async (): Promise<OwnedStoresRead<T> | "busy" | "late"> => {
    let revision = await stores.private.revision(did);
    let before: readonly string[] | undefined;
    for (let reads = 0; reads < LIST_READS; reads += 1) {
      if (performance.now() >= ends) return "late";
      const [open, closed, other] = await Promise.all([
        readStore(stores.public, did),
        readStore(stores.private, did),
        beside(),
      ]);
      const read = { public: open, private: closed, beside: other };
      // The caller answers why, and gives no list.
      if (!open.ok || !closed.ok) return read;
      const now = await stores.private.revision(did);
      const named = [open, closed].map((store) => ({ store, keys: cardRefs(did, store.page).map((ref) => ref.rkey) }));
      const listed = new Set(named.flatMap(({ store, keys }) => keys.filter((rkey) => store.records.has(rkey))));
      const whole = named.every(({ keys }) => keys.every((rkey) => listed.has(rkey)));
      if (whole && revision.ok && now.ok && now.rev === revision.rev) return read;
      if (before?.every((rkey) => listed.has(rkey)) === true) return read;
      before = [...listed];
      revision = now;
    }
    return "busy";
  };
  return within(stores.private.asOne(settled), ms, "late");
}
