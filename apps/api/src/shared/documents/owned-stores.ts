// The member's cards in both places at once: their repo and their personal space. A move writes the card where it goes
// before it deletes it where it was, so two reads side by side can find it in neither.
import { within } from "../../utils/within.ts";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "../store-failure.ts";
import type { CardRepo, ListedRecord, ReadUntil, SpaceCardRepo } from "./card-repo.ts";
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
async function readStore(repo: CardRepo, did: Did, until: ReadUntil): Promise<StoreRead> {
  const [page, listed] = await Promise.all([repo.loadPage(did, until), repo.listRecords(did, CARD_COLLECTION, until)]);
  if (!page.ok) return { ok: false, reason: page.failure };
  if (!listed.ok) return { ok: false, reason: listed.failure };
  return { ok: true, page: page.value, records: new Map(listed.records.map((record) => [record.rkey, record])) };
}

/** The cards a page names that are in neither store, as one text. */
function missingFrom(did: Did, stores: readonly Extract<StoreRead, { ok: true }>[]): string {
  const named = stores.flatMap((store) => cardRefs(did, store.page).map((ref) => ref.rkey));
  const missing = named.filter((rkey) => !stores.some((store) => store.records.has(rkey)));
  return [...new Set(missing)].toSorted().join(" ");
}

/**
 * Both stores, and what `beside` reads with them, with no card missing because it was on its way between the two. Every
 * move commits to the space, so a read counts only when the space's revision is the same before and after it. If a page
 * then names a card neither store has, only a second such read that misses the same cards says that they are gone.
 * `busy` when no read could tell; `late` when the member's server took too long, and it is asked nothing from then on.
 */
export async function readOwnedStores<T>(
  stores: { readonly public: CardRepo; readonly private: SpaceCardRepo },
  did: Did,
  beside: () => Promise<T>,
  ms = LIST_MS,
): Promise<OwnedStoresRead<T> | "busy" | "late"> {
  const until: ReadUntil = { deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
  const settled = async (): Promise<OwnedStoresRead<T> | "busy" | "late"> => {
    let revision = await stores.private.revision(did, until);
    let gone: string | undefined;
    for (let reads = 0; reads < LIST_READS; reads += 1) {
      if (until.deadline.aborted) return "late";
      const [open, closed, other] = await Promise.all([
        readStore(stores.public, did, until),
        readStore(stores.private, did, until),
        beside(),
      ]);
      if (until.deadline.aborted) return "late";
      const read = { public: open, private: closed, beside: other };
      // The caller answers why, and gives no list.
      if (!open.ok || !closed.ok) return read;
      const now = await stores.private.revision(did, until);
      const still = revision.ok && now.ok && now.rev === revision.rev;
      const missing = still ? missingFrom(did, [open, closed]) : undefined;
      if (missing === "" || (missing !== undefined && missing === gone)) return read;
      gone = missing;
      revision = now;
    }
    return until.deadline.aborted ? "late" : "busy";
  };
  return within(stores.private.asOne(settled), ms, "late");
}
