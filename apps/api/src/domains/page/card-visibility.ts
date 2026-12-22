// Changing who sees one card: a public card lives in the member's repo, any other in their personal space. A move
// across stores writes the new copy first, so a failure leaves the card in both places, never neither. Picture
// handling is described in docs/domains.md.
import type { Did } from "../identity/index.ts";
import type { CardRepo } from "./card-repo.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "./page-commit.ts";
import { fileOf, imageUri, imageUris, withImages } from "../profile/pictures.ts";
import { CARD_COLLECTION, cardRef, entriesFit } from "./public-page.ts";
import type { StoreFailure } from "../profile/store.ts";
import {
  cardVisibility,
  MAIN_PAGE,
  namesLevel,
  PAGE_COLLECTION,
  readVisibility,
  type Visibility,
  withVisibility,
} from "./visibility.ts";

export type Stores = { readonly public: CardRepo; readonly private: CardRepo };

/** A picture's file, read from the store holding library image record `rkey` at `cid`; undefined when unreadable. */
export type PictureFiles = {
  read(store: keyof Stores, did: Did, rkey: string, cid: string): Promise<Uint8Array | undefined>;
};

type ReadFile = (
  did: Did,
  rkey: string,
  cid: string,
  viewer: Did,
) => Promise<{ readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false }>;

/** PictureFiles over a reader for each store: the public library's and the member's personal space's, read as them. */
export const pictureFiles = (read: { readonly public: ReadFile; readonly private: ReadFile }): PictureFiles => ({
  async read(store, did, rkey, cid) {
    const file = await read[store](did, rkey, cid, did);
    return file.ok ? file.bytes : undefined;
  },
});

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

/**
 * The page record with `entries`, keeping its other fields; null when `changed` entries break the lexicon or the page
 * would list too many.
 */
function withEntries(
  page: unknown,
  entries: readonly Entry[],
  now: string,
  changed: readonly Entry[] = [],
): Readonly<Record<string, unknown>> | null {
  const { $type: _type, ...kept } = (typeof page === "object" && page !== null ? page : {}) as Record<string, unknown>;
  const createdAt = typeof kept.createdAt === "string" ? kept.createdAt : now;
  const record = { ...kept, $type: PAGE_COLLECTION, cards: [...entries], createdAt };
  return entriesFit(entries.length, changed) ? record : null;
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

type Carried =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>>; readonly creates: readonly DocumentWrite[] }
  | { readonly ok: false; readonly reason: StoreFailure };

/**
 * Card `value` as written to `to`: each picture it names in `from` is named by a record of the same file in `to`, the
 * one already there or a copy made here.
 */
async function carryPictures(
  stores: Stores,
  files: PictureFiles,
  from: keyof Stores,
  did: Did,
  value: Readonly<Record<string, unknown>>,
): Promise<Carried> {
  const named = [...imageUris(value.content)].filter((uri) => uri.startsWith(imageUri(did, "")));
  if (named.length === 0) return { ok: true, value, creates: [] };
  const to = from === "public" ? stores.private : stores.public;
  const [held, there] = await Promise.all([
    stores[from].listRecords(did, IMAGE_COLLECTION),
    to.listRecords(did, IMAGE_COLLECTION),
  ]);
  if (!held.ok) return { ok: false, reason: held.failure };
  if (!there.ok) return { ok: false, reason: there.failure };
  const moved = new Map<string, { uri: string; cid: string }>();
  const creates: DocumentWrite[] = [];
  for (const uri of named) {
    const record = held.records.find((each) => imageUri(did, each.rkey) === uri);
    const file = record === undefined ? undefined : fileOf(record);
    // A use of a record that is gone, or that breaks the lexicon, shows nothing wherever the card is.
    if (record === undefined || file === undefined) continue;
    const same = there.records.find((each) => fileOf(each)?.file === file.file);
    if (same !== undefined) {
      moved.set(uri, { uri: imageUri(did, same.rkey), cid: same.cid });
      continue;
    }
    const bytes = await files.read(from, did, record.rkey, record.cid);
    if (bytes === undefined) return { ok: false, reason: "failed" };
    const sent = await to.uploadPicture(did, bytes);
    if (!sent.ok) return { ok: false, reason: "failure" in sent ? sent.failure : "failed" };
    if (sent.file.ref.$link !== file.file) return { ok: false, reason: "failed" };
    const copy = { ...(record.value as Readonly<Record<string, unknown>>), image: sent.file };
    const rkey = to.allocateRkey();
    moved.set(uri, { uri: imageUri(did, rkey), cid: await to.recordCid(copy) });
    creates.push({ op: "create", collection: IMAGE_COLLECTION, rkey, record: copy });
  }
  return { ok: true, value: { ...value, content: withImages(value.content, moved) }, creates };
}

/** The repo's image records card `rkey` names and no other card in the repo does, to delete with it. */
async function onlyUsedBy(repo: CardRepo, did: Did, rkey: string, value: unknown) {
  const named = imageUris(
    typeof value === "object" && value !== null ? (value as { content?: unknown }).content : null,
  );
  if (named.size === 0) return { ok: true as const, writes: [] };
  const cards = await repo.listRecords(did, CARD_COLLECTION);
  if (!cards.ok) return { ok: false as const, reason: cards.failure };
  const kept = new Set<string>();
  for (const card of cards.records) {
    if (card.rkey === rkey) continue;
    const content =
      typeof card.value === "object" && card.value !== null ? (card.value as { content?: unknown }).content : null;
    for (const uri of imageUris(content)) kept.add(uri);
  }
  const writes: DocumentWrite[] = [...named]
    .filter((uri) => uri.startsWith(imageUri(did, "")) && !kept.has(uri))
    .map((uri) => ({ op: "delete", collection: IMAGE_COLLECTION, rkey: uri.slice(imageUri(did, "").length) }));
  return { ok: true as const, writes };
}

/** Writes the level out on a page that names none, as the public page it is. */
async function nameLevel(repo: CardRepo, did: Did, now: string) {
  const head = await repo.latestCommit(did);
  if (!head.ok) return { ok: false as const, reason: head.failure };
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false as const, reason: page.failure };
  if (page.value === null || namesLevel(page.value)) return { ok: false as const, reason: "conflict" as const };
  const { record } = withVisibility("public", page.value, now);
  return commit(repo, did, head.cid, [{ op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record }]);
}

/**
 * Sets card `rkey`'s own level (null: same as the page) when it is still at `cid`, moving it between repo and space
 * when its place changes. Answers the card's CID. A page that never named its level gets it written out before its first
 * card leaves the repo, or nobody could be shown that card (visibility.ts `cardsLevel`); not while the space already
 * holds cards, which can be a closed page's.
 */
export async function setCardVisibility(
  stores: Stores,
  did: Did,
  rkey: string,
  cid: string,
  level: Visibility | null,
  now: string,
  files: PictureFiles,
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
    const moved = leveled(entry, level);
    const record = withEntries(
      fromPage.ok ? fromPage.value : null,
      source.entries.map((each, index) => (index === source.at ? moved : each)),
      now,
      [moved],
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

  const first = privatePage.ok && entriesOf(did, privatePage.value, rkey).entries.length === 0;
  if (to === stores.private && first && !namesLevel(publicPage.value)) {
    const named = await nameLevel(stores.public, did, now);
    if (!named.ok) return named;
    return setCardVisibility(stores, did, rkey, cid, level, now, files);
  }

  // Into the new store first: the card under the same key, its entry last on that page.
  const target = await to.latestCommit(did);
  if (!target.ok) return { ok: false, reason: target.failure };
  const targetPage = await to.loadPage(did);
  if (!targetPage.ok) return { ok: false, reason: targetPage.failure };
  const arrived = leveled(entry, level);
  const placed = withEntries(targetPage.value, [...entriesOf(did, targetPage.value, rkey).entries, arrived], now, [
    arrived,
  ]);
  if (placed === null) return { ok: false, reason: "page_invalid" };
  const carried = await carryPictures(
    stores,
    files,
    from === stores.public ? "public" : "private",
    did,
    card.value as Readonly<Record<string, unknown>>,
  );
  if (!carried.ok) return carried;
  const written = await commit(to, did, target.cid, [
    ...carried.creates,
    { op: "create", collection: CARD_COLLECTION, rkey, record: carried.value },
    {
      op: targetPage.value === null ? "create" : "update",
      collection: PAGE_COLLECTION,
      rkey: MAIN_PAGE,
      record: placed,
    },
  ]);
  if (!written.ok) return written;
  // Then out of the old one; its head is read again, as nothing else moved it.
  const left = withEntries(
    fromPage.ok ? fromPage.value : null,
    source.entries.filter((_, index) => index !== source.at),
    now,
  );
  if (left === null) return { ok: false, reason: "page_invalid" };
  const pictures =
    from === stores.public ? await onlyUsedBy(from, did, rkey, card.value) : { ok: true as const, writes: [] };
  if (!pictures.ok) return pictures;
  const removed = await commit(from, did, head.cid, [
    { op: "delete", collection: CARD_COLLECTION, rkey },
    { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: left },
    ...pictures.writes,
  ]);
  if (!removed.ok) return removed;
  const moved = written.records.find((record) => record.rkey === rkey)?.cid;
  return moved === undefined ? { ok: false, reason: "unconfirmed" } : answer(moved);
}

/**
 * After the page's own level changed, moves every card whose place no longer matches its level. Answers how many could
 * not be moved; the page's queued change (appview.page_change) has the graph worker retry them. Private cards are
 * published only on a page that names its level (visibility.ts `cardsLevel`).
 */
export async function rehomeCards(
  stores: Stores,
  did: Did,
  now: string,
  files: PictureFiles,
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
  const publishes = namesLevel(page.value);
  const [open, closed] = await Promise.all([read(stores.public, did), read(stores.private, did)]);
  const misplaced = [
    ...(open.ok ? open.cards.filter((card) => cardVisibility(level, card.visibility) !== "public") : []),
    ...(closed.ok && publishes
      ? closed.cards.filter((card) => cardVisibility(level, card.visibility) === "public")
      : []),
  ];
  let unmoved = (open.ok ? 0 : 1) + (closed.ok ? 0 : 1);
  // One at a time: each move swaps on both stores' heads, which the one before it changed.
  for (const card of misplaced) {
    const moved = await setCardVisibility(stores, did, card.rkey, card.cid, card.visibility ?? null, now, files);
    if (!moved.ok) unmoved += 1;
  }
  return unmoved;
}
