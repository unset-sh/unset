// Changing who sees one card. A card is stored where its level puts it, against the page's own (visibility.ts
// `cardVisibility`): a public one in the member's repo, any other in their personal space. A change within one store
// rewrites only the card's page entry. A change across stores writes the card and its entry in the new store
// first, then deletes them from the old one, so a failure part way leaves the card in both places, never in neither;
// the next change of its level keeps the copy where that level puts it and deletes the other.
// shortcut: a card's pictures (library image records) stay where they were published, so a picture in a card made
// private stays public on the network; move them with the card once private pictures are read through the owner's grant.
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { CARD_COLLECTION, cardRef, parsedPage } from "./public-page.ts";
import type { StoreFailure } from "./store.ts";
import { cardVisibility, MAIN_PAGE, PAGE_COLLECTION, readVisibility, type Visibility } from "./visibility.ts";

export type Stores = { readonly public: CardRepo; readonly private: CardRepo };

export type VisibilityChange =
  | { readonly ok: true; readonly cid: string; readonly visibility?: Visibility }
  | { readonly ok: false; readonly reason: StoreFailure | "not_found" | "conflict" | "unconfirmed" | "page_invalid" };

type Entry = Readonly<Record<string, unknown>>;

/** The page's entries, and the index of the card's first one, or undefined when the page does not name it. */
function entriesOf(did: Did, page: unknown, rkey: string) {
  const entries: readonly Entry[] = Array.isArray((page as { cards?: unknown } | null)?.cards)
    ? ((page as { cards: Entry[] }).cards ?? [])
    : [];
  const at = entries.findIndex((entry) => typeof entry.uri === "string" && cardRef(did, entry.uri)?.rkey === rkey);
  return { entries, at: at === -1 ? undefined : at };
}

/** The page record with `entries`, keeping its other fields; null when the result breaks the lexicon. */
function withEntries(page: unknown, entries: readonly Entry[], now: string): Readonly<Record<string, unknown>> | null {
  const { $type: _type, ...kept } = (typeof page === "object" && page !== null ? page : {}) as Record<string, unknown>;
  const createdAt = typeof kept.createdAt === "string" ? kept.createdAt : now;
  const record = { ...kept, $type: PAGE_COLLECTION, cards: [...entries], createdAt };
  return parsedPage(record) === undefined ? null : record;
}

/** The entry with `level` as its own, or with none to follow the page. */
const leveled = (entry: Entry, level: Visibility | null): Entry => {
  const { visibility: _old, ...rest } = entry;
  return level === null ? rest : { ...rest, visibility: level };
};

/** One commit to `repo`, swapped on the head read before its page. */
async function commit(repo: CardRepo, did: Did, swap: string, writes: readonly DocumentWrite[]) {
  const result = await repo.applyWrites(did, writes, swap);
  return result.ok ? { ok: true as const, records: result.records } : { ok: false as const, reason: result.failure };
}

/** Deletes card `rkey` and its page entry from `repo`, where a move that failed part way left a copy. */
async function dropCopy(repo: CardRepo, did: Did, rkey: string, now: string) {
  const head = await repo.latestCommit(did);
  if (!head.ok) return { ok: false as const, reason: head.failure };
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false as const, reason: page.failure };
  const { entries, at } = entriesOf(did, page.value, rkey);
  const left = withEntries(
    page.value,
    entries.filter((_, index) => index !== at),
    now,
  );
  if (left === null) return { ok: false as const, reason: "page_invalid" as const };
  return commit(repo, did, head.cid, [
    { op: "delete", collection: CARD_COLLECTION, rkey },
    { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: left },
  ]);
}

/**
 * Sets card `rkey`'s own level (null: the same as the page) when it is still at `cid`, moving it between the repo and
 * the personal space when its place changes. Answers the card's CID where it now is.
 */
export async function setCardVisibility(
  stores: Stores,
  did: Did,
  rkey: string,
  cid: string,
  level: Visibility | null,
  now: string,
): Promise<VisibilityChange> {
  const publicPage = await stores.public.loadPage(did);
  if (!publicPage.ok) return { ok: false, reason: publicPage.failure };
  const privatePage = await stores.private.loadPage(did);
  if (!privatePage.ok && privatePage.failure !== "scope_missing") return { ok: false, reason: privatePage.failure };
  const inSpace = privatePage.ok && entriesOf(did, privatePage.value, rkey).at !== undefined;
  const inRepo = entriesOf(did, publicPage.value, rkey).at !== undefined;
  const to =
    cardVisibility(readVisibility(publicPage.value), level ?? undefined) === "public" ? stores.public : stores.private;
  const stale = inSpace && inRepo ? (to === stores.public ? stores.private : stores.public) : undefined;
  const from = stale !== undefined ? to : inSpace ? stores.private : stores.public;
  const answer = (at: string): VisibilityChange => ({
    ok: true,
    cid: at,
    ...(level === null ? {} : { visibility: level }),
  });

  const head = await from.latestCommit(did);
  if (!head.ok) return { ok: false, reason: head.failure };
  const card = await from.loadCard(did, rkey);
  if (!card.ok) return { ok: false, reason: card.failure };
  if (card.cid !== cid) {
    const other = stale === undefined ? undefined : await stale.loadCard(did, rkey);
    if (other?.ok !== true || other.cid !== cid) return { ok: false, reason: "conflict" };
  }
  const fromPage = from === stores.private ? privatePage : publicPage;
  const source = entriesOf(did, fromPage.ok ? fromPage.value : null, rkey);
  if (source.at === undefined) return { ok: false, reason: "not_found" };
  const entry = source.entries[source.at] as Entry;

  if (from === to) {
    const record = withEntries(
      fromPage.ok ? fromPage.value : null,
      source.entries.map((each, index) => (index === source.at ? leveled(each, level) : each)),
      now,
    );
    if (record === null) return { ok: false, reason: "page_invalid" };
    const done = await commit(from, did, head.cid, [
      { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record },
    ]);
    if (!done.ok) return done;
    if (stale !== undefined) {
      const cleared = await dropCopy(stale, did, rkey, now);
      if (!cleared.ok) return cleared;
    }
    return answer(card.cid ?? cid);
  }

  // Into the new store first: the card under the same key, its entry last on that page.
  const target = await to.latestCommit(did);
  if (!target.ok) return { ok: false, reason: target.failure };
  const targetPage = await to.loadPage(did);
  if (!targetPage.ok) return { ok: false, reason: targetPage.failure };
  const placed = withEntries(
    targetPage.value,
    [...entriesOf(did, targetPage.value, rkey).entries, leveled(entry, level)],
    now,
  );
  if (placed === null) return { ok: false, reason: "page_invalid" };
  const value = card.value as Readonly<Record<string, unknown>>;
  const written = await commit(to, did, target.cid, [
    { op: "create", collection: CARD_COLLECTION, rkey, record: value },
    {
      op: targetPage.value === null ? "create" : "update",
      collection: PAGE_COLLECTION,
      rkey: MAIN_PAGE,
      record: placed,
    },
  ]);
  if (!written.ok) return written;
  // Then out of the old one. The old head is read again: the card was read from it above, and nothing else moved it.
  const left = withEntries(
    fromPage.ok ? fromPage.value : null,
    source.entries.filter((_, index) => index !== source.at),
    now,
  );
  if (left === null) return { ok: false, reason: "page_invalid" };
  const removed = await commit(from, did, head.cid, [
    { op: "delete", collection: CARD_COLLECTION, rkey },
    { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: left },
  ]);
  if (!removed.ok) return removed;
  const moved = written.records.find((record) => record.rkey === rkey)?.cid;
  return moved === undefined ? { ok: false, reason: "unconfirmed" } : answer(moved);
}

/**
 * After the page's own level changed: every card whose place no longer matches its level against the page's moves
 * there, keeping its own level (a card that follows the page goes private with a page that does). Answers how many
 * could not be moved; the next change of level, the page's or the card's, tries them again.
 */
export async function rehomeCards(
  stores: Stores,
  did: Did,
  now: string,
  read: (
    repo: CardRepo,
    did: Did,
  ) => Promise<
    | { readonly ok: true; readonly cards: readonly { rkey: string; cid: string; visibility?: Visibility }[] }
    | { readonly ok: false }
  >,
): Promise<number> {
  const page = await stores.public.loadPage(did);
  if (!page.ok) return 1;
  const level = readVisibility(page.value);
  const [open, closed] = await Promise.all([read(stores.public, did), read(stores.private, did)]);
  const misplaced = [
    ...(open.ok ? open.cards.filter((card) => cardVisibility(level, card.visibility) !== "public") : []),
    ...(closed.ok ? closed.cards.filter((card) => cardVisibility(level, card.visibility) === "public") : []),
  ];
  let unmoved = (open.ok ? 0 : 1) + (closed.ok ? 0 : 1);
  // One at a time: each move swaps on both stores' heads, which the one before it changed.
  for (const card of misplaced) {
    const moved = await setCardVisibility(stores, did, card.rkey, card.cid, card.visibility ?? null, now);
    if (!moved.ok) unmoved += 1;
  }
  return unmoved;
}
