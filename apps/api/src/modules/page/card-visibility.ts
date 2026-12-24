// Changing who sees one card: a public card lives in the member's repo, any other in their personal space. A move
// across stores writes the new copy first, so a failure leaves the card in both places, never neither. A change to
// fewer people is recorded before anything else (narrowing.ts), so a copy left behind is shown to nobody. Picture
// handling is described in docs/domains.md.
import { isDeepStrictEqual } from "node:util";
import type { Did } from "../../shared/identity/index.ts";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { imageUri, namedImages, renamedCard, withImages } from "../../shared/documents/card-pictures.ts";
import { isSent } from "../../shared/documents/own-pictures.ts";
import { fileOf } from "./pictures.ts";
import { mayPass, type OwnedStores, readOwnedDocuments } from "../../shared/documents/own-documents.ts";
import { CARD_COLLECTION, cardRef, cardRefs, entriesFit } from "../../shared/documents/public-page.ts";
import { endLateWrites, moveHead } from "../../shared/documents/repo-head.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import {
  changeUnread,
  heldFor,
  heldPage,
  holds,
  holdTo,
  isDeletedForGood,
  letGo,
  type Narrowing,
  type Narrowings,
  pictureKeys,
  pictureRow,
  type ShownLevel,
  stricter,
  withPictureKeys,
  WHOLE_PAGE,
} from "../../shared/documents/narrowing.ts";
import {
  cardVisibility,
  MAIN_PAGE,
  namesLevel,
  narrows,
  PAGE_COLLECTION,
  readVisibility,
  type Visibility,
  withVisibility,
} from "../../shared/documents/visibility.ts";

export type Stores = { readonly public: CardRepo; readonly private: CardRepo };

/**
 * A picture's file, read from the store holding library image record `rkey` at `cid`: the very file the record names, or
 * undefined. From the public repo it is the file as it is kept there, so that the space stores it under the same CID.
 * From the space it comes without its metadata, which may say where a photo was taken: what is made public is that file.
 */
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

/** What a card's move works with. The caller holds the page's lock. */
export type CardMoves = {
  readonly stores: Stores;
  readonly files: PictureFiles;
  readonly narrowings: Narrowings;
  /** What others are shown now, told without the member's PDS; left out, nobody can tell. */
  readonly shownLevel?: ShownLevel;
  /** Takes the audiences' copies away before a source changes; false when some stayed. */
  readonly withdraw: (did: Did) => Promise<boolean>;
  /**
   * Records, before a card moves, that a publication and the pictures it leaves behind are owed (copies.ts); false when
   * that failed. `withdraw` does so too.
   */
  readonly expect: (did: Did) => Promise<boolean>;
  /** An ISO 8601 time, for a first page's createdAt. */
  readonly now: () => string;
  /** Whether the caller still has the page's turn; without it nothing may be written any more. */
  readonly held: () => boolean;
  /** Asked right before a card is written to the public repo; left out, it may be. */
  readonly mayOpen?: () => Promise<boolean>;
  /** The page job found the public repo in an older state than one known here, so its head is not moved (repo-head.ts). */
  readonly behind?: boolean;
};

export type VisibilityChange =
  | {
      readonly ok: true;
      readonly cid: string;
      readonly visibility?: Visibility;
      /** The recorded change this finished at the PDS, for `landed` once the audiences are published. */
      readonly narrowing?: Narrowing;
    }
  | {
      readonly ok: false;
      /**
       * `two_versions`: the copies differ, a picture is no longer the one the card names, or only the member may open the
       * card; each waits for them.
       */
      readonly reason: StoreFailure | "not_found" | "conflict" | "two_versions" | "unconfirmed" | "page_invalid";
      /** The change on record holds others to the level asked for, and cannot be called saved: see `recordUnread`. */
      readonly unsure?: true;
    };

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

/** The entry with `level` as its own, or with none to follow the page. One that breaks the lexicon keeps its card only. */
const leveled = (entry: Entry, level: Visibility | null): Entry => {
  const { visibility: _old, ...rest } = entry;
  const kept = entriesFit(1, [rest]) ? rest : { uri: entry.uri };
  return level === null ? kept : { ...kept, visibility: level };
};

/** One commit to `repo`, swapped on the head read before its page. */
async function commit(repo: CardRepo, did: Did, swap: string, writes: readonly DocumentWrite[]) {
  const result = await repo.applyWrites(did, writes, swap);
  return result.ok ? { ok: true as const, records: result.records } : { ok: false as const, reason: result.failure };
}

/**
 * `record` as the page of `side`. The repo's page is only ever changed here: a card's move that made one would give the
 * member a page that no one chose the readers of. The space's is made with its first card.
 */
const pageWrite = (side: Pick<Side, "name" | "page">, record: Readonly<Record<string, unknown>>): DocumentWrite => ({
  op: side.page === null && side.name === "private" ? "create" : "update",
  collection: PAGE_COLLECTION,
  rkey: MAIN_PAGE,
  record,
});

type Carried =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>>; readonly creates: readonly DocumentWrite[] }
  | { readonly ok: false; readonly reason: StoreFailure | "two_versions" };

/**
 * The library images card `value` names in `from`: `moved` gives each its record of the same file in the other store,
 * `missing` lists those with none there. `replaced`: one of them is by now another version than the card names.
 */
async function carriedImages(stores: Stores, from: keyof Stores, did: Did, value: Entry) {
  const moved = new Map<string, { uri: string; cid: string }>();
  const missing: {
    readonly uri: string;
    readonly record: ListedRecord;
    readonly file: string;
    /** Whether the other store has another picture under this one's key. */
    readonly taken: boolean;
  }[] = [];
  const uses = namedImages(value.content).filter(({ uri }) => uri.startsWith(imageUri(did, "")));
  if (uses.length === 0) return { ok: true as const, moved, missing, replaced: false, there: [] };
  const to = from === "public" ? stores.private : stores.public;
  const [held, there] = await Promise.all([
    stores[from].listRecords(did, IMAGE_COLLECTION),
    to.listRecords(did, IMAGE_COLLECTION),
  ]);
  if (!held.ok) return { ok: false as const, reason: held.failure };
  if (!there.ok) return { ok: false as const, reason: there.failure };
  const records = new Map(held.records.map((each) => [imageUri(did, each.rkey), each]));
  const replaced = uses.some(({ uri, cid }) => records.has(uri) && records.get(uri)?.cid !== cid);
  for (const uri of new Set(uses.map((use) => use.uri))) {
    const record = records.get(uri);
    const file = record === undefined ? undefined : fileOf(record);
    // A use of a record that is gone, or that breaks the lexicon, shows nothing wherever the card is.
    if (record === undefined || file === undefined) continue;
    const own = there.records.find((each) => each.rkey === record.rkey);
    const same = [own, ...there.records].find((each) => each !== undefined && fileOf(each)?.file === file.file);
    if (same === undefined) missing.push({ uri, record, file: file.file, taken: own !== undefined });
    else moved.set(uri, { uri: imageUri(did, same.rkey), cid: same.cid });
  }
  return { ok: true as const, moved, missing, replaced, there: there.records };
}

/**
 * Card `value` as written to `to`: each picture it names in `from` is named by a record of the same file in `to`, the
 * one already there or a copy made here, under the key it has if that is free. A private picture is only made public as
 * the version the card names. A public one replaced meanwhile goes along as it is: everyone could see it already, and
 * it must not keep a card from closing. A card
 * the new addresses would break, such as a text too long by them, is refused before anything is written.
 */
async function carryPictures(
  stores: Stores,
  files: PictureFiles,
  from: keyof Stores,
  did: Did,
  value: Readonly<Record<string, unknown>>,
): Promise<Carried> {
  const found = await carriedImages(stores, from, did, value);
  if (!found.ok) return found;
  if (from === "private" && found.replaced) return { ok: false, reason: "two_versions" };
  const to = from === "public" ? stores.private : stores.public;
  const creates: DocumentWrite[] = [];
  const free = (uri: string) => ![...found.moved.values()].some((each) => each.uri === uri);
  for (const { uri, record, file, taken } of found.missing) {
    const bytes = await files.read(from, did, record.rkey, record.cid);
    if (bytes === undefined) return { ok: false, reason: "failed" };
    const sent = await to.uploadPicture(did, bytes);
    if (!sent.ok) return { ok: false, reason: "failure" in sent ? sent.failure : "failed" };
    const kept = sent.file.ref.$link;
    // The space keeps the very file of the repo; the repo may get one without the metadata, and never one a server made.
    if (from === "public" ? kept !== file : !(await isSent(kept, file, bytes))) return { ok: false, reason: "failed" };
    // Made by an earlier try, or by the last time the card was public.
    const made = found.there.find((each) => fileOf(each)?.file === kept && free(imageUri(did, each.rkey)));
    if (made !== undefined) {
      found.moved.set(uri, { uri: imageUri(did, made.rkey), cid: made.cid });
      continue;
    }
    const copy = { ...(record.value as Readonly<Record<string, unknown>>), image: sent.file };
    const rkey = taken ? to.allocateRkey() : record.rkey;
    found.moved.set(uri, { uri: imageUri(did, rkey), cid: await to.recordCid(copy) });
    creates.push({ op: "create", collection: IMAGE_COLLECTION, rkey, record: copy });
  }
  const renamed = renamedCard(value, found.moved);
  return renamed === undefined ? { ok: false, reason: "failed" } : { ok: true, value: renamed, creates };
}

const UNLISTED = -1;
/** `at`: its place on the page, or UNLISTED when the store holds the card and its page does not name it. */
type Copy = { readonly at: number; readonly entry: Entry; readonly value: unknown; readonly cid: string | null };
/** One store as a move found it: its head, read before the page the writes are built from, and its copy of the card. */
type Side = {
  readonly name: keyof Stores;
  readonly repo: CardRepo;
  readonly head: string;
  /** The public repo's revision at that head. */
  readonly rev: string | undefined;
  readonly page: unknown;
  readonly entries: readonly Entry[];
  readonly copy: Copy | undefined;
};

async function sideOf(
  stores: Stores,
  name: keyof Stores,
  did: Did,
  rkey: string,
): Promise<{ readonly ok: true; readonly side: Side } | { readonly ok: false; readonly reason: StoreFailure }> {
  const repo = stores[name];
  const head = await repo.latestCommit(did);
  if (!head.ok) return { ok: false, reason: head.failure };
  // Both after the head. The card is asked of the store itself: a page that no longer names it does not mean it is gone.
  const [page, card] = await Promise.all([repo.loadPage(did), repo.loadCard(did, rkey)]);
  if (!page.ok) return { ok: false, reason: page.failure };
  const { entries, at } = entriesOf(did, page.value, rkey);
  const found = { name, repo, head: head.cid, rev: head.rev, page: page.value, entries };
  if (!card.ok && card.failure !== "not_found") return { ok: false, reason: card.failure };
  const entry = at === undefined ? { uri: `at://${did}/${CARD_COLLECTION}/${rkey}` } : (entries[at] as Entry);
  const copy = card.ok ? { at: at ?? UNLISTED, entry, value: card.value, cid: card.cid } : undefined;
  return { ok: true, side: { ...found, copy } };
}

/**
 * Whether the public copy `open` is what moving the private one makes: the same card, each picture in it the private one's
 * file or that file without its metadata.
 */
async function isOpened(stores: Stores, files: PictureFiles, did: Did, open: Entry, closed: Entry): Promise<boolean> {
  const [shown, kept] = [namedImages(open.content), namedImages(closed.content)];
  if (kept.length === 0 || shown.length !== kept.length) return false;
  const [inRepo, inSpace] = await Promise.all([
    stores.public.listRecords(did, IMAGE_COLLECTION),
    stores.private.listRecords(did, IMAGE_COLLECTION),
  ]);
  if (!inRepo.ok || !inSpace.ok) return false;
  const moved = new Map<string, { uri: string; cid: string }>();
  for (const [index, use] of kept.entries()) {
    const to = shown[index] as (typeof shown)[number];
    if (moved.has(use.uri)) continue;
    const find = (records: readonly ListedRecord[], { uri, cid }: typeof use) =>
      records.find((each) => imageUri(did, each.rkey) === uri && each.cid === cid);
    const [original, copy] = [find(inSpace.records, use), find(inRepo.records, to)];
    const [file, made] = [original && fileOf(original)?.file, copy && fileOf(copy)?.file];
    if (original === undefined || file === undefined || made === undefined) return false;
    if (made !== file) {
      const bytes = await files.read("private", did, original.rkey, original.cid);
      if (bytes === undefined || !(await isSent(made, file, bytes))) return false;
    }
    moved.set(use.uri, to);
  }
  return isDeepStrictEqual({ ...closed, content: withImages(closed.content, moved) }, open);
}

/** Whether one copy is what moving the other makes, so removing either loses nothing. */
export async function sameCard(
  stores: Stores,
  files: PictureFiles,
  did: Did,
  open: Pick<Copy, "value">,
  closed: Pick<Copy, "value">,
): Promise<boolean> {
  if (isDeepStrictEqual(open.value, closed.value)) return true;
  const named = await carriedImages(stores, "public", did, open.value as Entry);
  if (!named.ok) return false;
  const content = withImages((open.value as Entry).content, named.moved);
  if (named.missing.length === 0 && isDeepStrictEqual({ ...(open.value as Entry), content }, closed.value)) return true;
  return isOpened(stores, files, did, open.value as Entry, closed.value as Entry);
}

/**
 * Takes the card and its entry on any page there is out of `side`. Its pictures stay until the space has them
 * (loose-pictures.ts).
 */
async function remove(did: Did, rkey: string, side: Side, copy: Copy, now: string) {
  const left = withEntries(
    side.page,
    side.entries.filter((_, index) => index !== copy.at),
    now,
  );
  if (left === null) return { ok: false as const, reason: "page_invalid" as const };
  return commit(side.repo, did, side.head, [
    { op: "delete", collection: CARD_COLLECTION, rkey },
    ...(side.page === null ? [] : [pageWrite(side, left)]),
  ]);
}

/** `entries` with `entry` in place `at`, or after the others when it had none. */
const placedAt = (entries: readonly Entry[], at: number, entry: Entry): readonly Entry[] =>
  at === UNLISTED ? [...entries, entry] : entries.map((each, index) => (index === at ? entry : each));

/**
 * Gives the copy already in `side` its new level; answers its CID. `always`: also when it has that level, so the head
 * moves and an older change's write to `side` is refused. The copy that stays needs that before the other one goes.
 */
async function relevel(did: Did, side: Side, copy: Copy, level: Visibility | null, now: string, always: boolean) {
  if (!always && copy.at !== UNLISTED && (copy.entry.visibility ?? null) === level)
    return { ok: true as const, cid: copy.cid };
  const entry = leveled(copy.entry, level);
  const record = withEntries(side.page, placedAt(side.entries, copy.at, entry), now, [entry]);
  if (record === null) return { ok: false as const, reason: "page_invalid" as const };
  const done = await commit(side.repo, did, side.head, [pageWrite(side, record)]);
  return done.ok ? { ok: true as const, cid: copy.cid } : done;
}

/** Adds each picture record in `creates` whose file is being deleted to that deletion, before it is written. */
async function noteCopies(narrowings: Narrowings, did: Did, creates: readonly DocumentWrite[]): Promise<void> {
  for (const write of creates) {
    const file = write.op === "create" ? fileOf({ rkey: write.rkey, cid: "", value: write.record })?.file : undefined;
    const row = file === undefined ? undefined : heldFor(await narrowings.of(did), pictureRow(file));
    if (row !== undefined)
      await narrowings.update(did, row, { sourceCid: withPictureKeys(pictureKeys(row), [write.rkey]) });
  }
}

/** Writes `copy`, held in `from`, into `to` under the same key, over any copy there; answers its CID. */
async function copyInto(
  { stores, files, narrowings, mayOpen }: CardMoves,
  did: Did,
  rkey: string,
  { from, to, copy, level, now }: { from: Side; to: Side; copy: Copy; level: Visibility | null; now: string },
) {
  const entry = leveled(copy.entry, level);
  const entries = placedAt(to.entries, to.copy?.at ?? UNLISTED, entry);
  const record = withEntries(to.page, entries, now, [entry]);
  if (record === null) return { ok: false as const, reason: "page_invalid" as const };
  const carried = await carryPictures(stores, files, from.name, did, copy.value as Entry);
  if (!carried.ok) return carried;
  await noteCopies(narrowings, did, carried.creates);
  // Pictures can take long to carry.
  if (to.name === "public" && (await mayOpen?.()) === false) return { ok: false as const, reason: "failed" as const };
  const written = await commit(to.repo, did, to.head, [
    ...carried.creates,
    { op: to.copy === undefined ? "create" : "update", collection: CARD_COLLECTION, rkey, record: carried.value },
    pageWrite(to, record),
  ]);
  if (!written.ok) return written;
  return {
    ok: true as const,
    cid: written.records.find((each) => each.rkey === rkey)?.cid ?? null,
    value: carried.value,
  };
}

const PUT_BACK_TRIES = 3;

/**
 * The private copy must be there, and on the page, once the public one is gone. One that is missing is written again from
 * `value`. One that is there is never written over: it only gets its place back, and when it holds something else than
 * this move wrote, another app changed it meanwhile and the member is asked (`two_versions`).
 */
async function keepPrivate(stores: Stores, did: Did, rkey: string, value: unknown, entry: Entry, now: string) {
  let reason: StoreFailure | "conflict" | "unconfirmed" = "failed";
  for (let tries = 0; tries < PUT_BACK_TRIES; tries += 1) {
    const found = await sideOf(stores, "private", did, rkey);
    if (!found.ok) {
      reason = found.reason;
      continue;
    }
    const { side } = found;
    if (side.copy !== undefined && side.copy.at !== UNLISTED) return { ok: true as const };
    const record = withEntries(side.page, [...side.entries, entry], now, [entry]);
    if (record === null) return { ok: false as const, reason: "page_invalid" as const };
    const missing: DocumentWrite[] =
      side.copy === undefined
        ? [{ op: "create", collection: CARD_COLLECTION, rkey, record: value as Readonly<Record<string, unknown>> }]
        : [];
    const written = await commit(side.repo, did, side.head, [...missing, pageWrite(side, record)]);
    if (written.ok)
      return side.copy === undefined || isDeepStrictEqual(side.copy.value, value)
        ? { ok: true as const }
        : { ok: false as const, reason: "two_versions" as const };
    reason = written.reason;
  }
  return { ok: false as const, reason };
}

/** Whether a card's own level `to` is for fewer people than `from`, whatever its page is; null is as open as any page. */
const ownNarrows = (from: Visibility | null, to: Visibility | null): boolean =>
  narrows(from ?? "public", to ?? "public");

/**
 * The own level for the fewest people: `level`, or one that `entries` name for card `rkey`. The page's is left out of
 * it: one that keeps the card to as few now may be opened later.
 */
function fewestOf(did: Did, rkey: string, level: Visibility | null, entries: readonly Entry[]): Visibility | null {
  let fewest = level;
  for (const { uri, visibility } of entries) {
    if (visibility === undefined || typeof uri !== "string" || cardRef(did, uri)?.rkey !== rkey) continue;
    const named = readVisibility({ visibility });
    if (ownNarrows(fewest, named)) fewest = named;
  }
  return fewest;
}

/**
 * The version a change to a card that is there takes the place of, when `row` is a finished deletion: another app made
 * the card again (`Narrowings.begin`). Undefined for any other row, which a change simply replaces.
 */
const overDeletion = (row: Narrowing | undefined): string | undefined =>
  row !== undefined && isDeletedForGood(row) ? row.version : undefined;

/**
 * The member's change to a card that cannot be read, for `reason`: one to fewer people is recorded all the same, and the
 * page job makes it later; one to more people changes nothing. When neither is certain, or the member chose between
 * two versions, the level is recorded, since it can only close the card, and the change is `unsure`.
 */
async function recordUnread(
  { narrowings, shownLevel }: CardMoves,
  did: Did,
  ask: { readonly rkey: string; readonly cid: string | null; readonly level: Visibility | null },
  row: Narrowing | undefined,
  by: "member" | "choice",
  reason: StoreFailure,
): Promise<VisibilityChange> {
  const { rkey, cid, level } = ask;
  // Deleted for good, as far as anyone can tell now.
  if (overDeletion(row) !== undefined) return { ok: false, reason };
  // A card that follows its page is as open as a card can be.
  const change = level === null ? "wider" : changeUnread(level, await shownLevel?.(did, rkey), row);
  if (level === null || change === "wider") return { ok: false, reason };
  const sourceCid = (row !== undefined && holds(row) ? row.sourceCid : null) ?? cid;
  await narrowings.begin(did, { card: rkey, level, ownLevel: level, withPage: false, sourceCid });
  return { ok: false, reason, ...(change === "narrower" && by === "member" ? {} : { unsure: true as const }) };
}

/**
 * Sets card `rkey`'s own level (null: same as the page), moving it between repo and space when its place changes, and
 * answers its CID. `cid` is the version the asker saw, or null for whichever is there. `by`: the member; the member's
 * choice of the one version to keep (`choice`); their page, whose level the card follows; or a retry of the recorded
 * change. Two copies that differ are both kept, and shown to nobody else, until the member chooses.
 *
 * A page that never named its level gets it written out before its first card leaves the repo, or nobody could be shown
 * that card (visibility.ts `cardsLevel`); not while the space already holds cards, which can be a closed page's.
 */
export async function setCardVisibility(
  moves: CardMoves,
  did: Did,
  rkey: string,
  cid: string | null,
  level: Visibility | null,
  by: "member" | "choice" | "page" | "retry" = "member",
): Promise<VisibilityChange> {
  const { stores, narrowings } = moves;
  const now = moves.now();
  const recorded = await narrowings.of(did);
  const row = recorded.find((each) => each.card === rkey);
  const held = row !== undefined && holds(row) ? row : undefined;

  const unread = ({ reason }: { readonly reason: StoreFailure }): VisibilityChange | Promise<VisibilityChange> =>
    by === "member" || by === "choice"
      ? recordUnread(moves, did, { rkey, cid, level }, row, by, reason)
      : { ok: false, reason };

  const [openSide, closedSide] = await Promise.all([
    sideOf(stores, "public", did, rkey),
    sideOf(stores, "private", did, rkey),
  ]);
  if (!openSide.ok) return unread(openSide);
  // No page, or one that names no level, opens nothing: a card in the repo may stay as it is there, but no private one,
  // nor the private version of two, goes there.
  const { page: openPage, copy: inRepo } = openSide.side;
  const staysOpen = inRepo !== undefined && (by !== "choice" || cid === inRepo.cid);
  const opensNone = openPage === null || (!staysOpen && !namesLevel(openPage));
  const pageLevel = opensNone ? "only-me" : readVisibility(heldPage(did, openPage, recorded));
  const asked = cardVisibility(pageLevel, level ?? undefined);
  // A grant without the space permission has no private cards; it cannot make one either.
  if (!closedSide.ok && (closedSide.reason !== "scope_missing" || asked !== "public")) return unread(closedSide);
  const open = openSide.side;
  const closed: Side = closedSide.ok
    ? closedSide.side
    : { name: "private", repo: stores.private, head: "", rev: undefined, page: null, entries: [], copy: undefined };

  const [to, from] = asked === "public" ? [open, closed] : [closed, open];
  const both = open.copy !== undefined && closed.copy !== undefined;
  const matching = open.copy && closed.copy ? await sameCard(stores, moves.files, did, open.copy, closed.copy) : true;
  // Asked again after a lost answer, a narrowing may still name the version it started from.
  const again = matching && held !== undefined && !narrows(asked, held.level) ? [held.sourceCid] : [];
  const known = [open.copy?.cid, closed.copy?.cid, ...again];
  const listed = [open.copy, closed.copy].find((copy) => copy !== undefined && copy.at !== UNLISTED);
  // On neither page, a record is no card of the member's here, unless a change to it is still to be finished.
  if ((open.copy ?? closed.copy) === undefined || (listed === undefined && held === undefined))
    return { ok: false, reason: "not_found" };
  if (cid !== null && !known.includes(cid)) return { ok: false, reason: "conflict" };
  const record = (state: Pick<Narrowing, "level">) =>
    narrowings.begin(
      did,
      {
        card: rkey,
        level: state.level,
        ownLevel: level,
        withPage: by === "page",
        sourceCid: open.copy?.cid ?? row?.sourceCid ?? null,
      },
      overDeletion(row),
    );

  if (!matching && by !== "choice") {
    // The page alone never closes a card that is public now because of a copy it left behind.
    if (by === "page" && asked === "public" && held === undefined) return { ok: false, reason: "two_versions" };
    const closedTo = asked === "public" ? "only-me" : asked;
    const kept = await record({ level: held === undefined ? closedTo : stricter(held.level, closedTo) });
    await narrowings.update(did, kept, { state: "conflict" });
    return { ok: false, reason: "two_versions" };
  }
  const fewest = fewestOf(did, rkey, level, [...open.entries, ...closed.entries]);
  // A card its page alone keeps from everyone goes where its page is by now.
  if (held !== undefined && (held.withPage ? by === "retry" : asOpenAsPage(held)) && narrows(asked, held.level)) {
    // Unless a page names fewer people for it. That may be from before the member's change, or another app's choice
    // since, so it is not opened without the member.
    const least = cardVisibility(pageLevel, fewest ?? undefined);
    if (narrows(asked, least) && (by === "page" || by === "retry")) {
      await narrowings.update(did, held, { state: "conflict" });
      return { ok: false, reason: "two_versions" };
    }
    if (by === "retry") return setCardVisibility(moves, did, rkey, cid, level, "page");
  }
  // `level` is from when the card was found out of place. Another app may have named fewer people for it since.
  if (by === "page" && fewest !== level) return setCardVisibility(moves, did, rkey, cid, fewest, by);
  // Any other retry finishes what was asked and never opens a card.
  if (by === "retry" && held !== undefined && narrows(asked, held.level)) {
    await narrowings.update(did, held, { state: "conflict" });
    return { ok: false, reason: "two_versions" };
  }
  // Two copies that match: the one already in place stays. Two that differ: the one the member named.
  const keep = to.copy !== undefined && (matching || to.copy.cid === cid) ? to.copy : undefined;
  // Before anything changes for anyone: `carryPictures` asks again when it copies them.
  if (asked === "public" && keep === undefined) {
    const pictures = await carriedImages(stores, "private", did, from.copy?.value as Entry);
    if (!pictures.ok) return pictures;
    if (pictures.replaced) {
      // The page opened, not the card, so nobody has told the member yet.
      if (by === "page") await narrowings.update(did, await record({ level: "only-me" }), { state: "conflict" });
      return { ok: false, reason: "two_versions" };
    }
  }

  const shown = (listed ?? open.copy ?? closed.copy) as Copy;
  const own = shown.entry.visibility;
  const recordLevel = cardVisibility(pageLevel, own);
  // Nor does it take away a level for fewer people that either page names for the card by now: that one stays, and the
  // change is over. Where the page keeps the card for now says nothing of it.
  if (by === "retry" && ownNarrows(level, fewest)) return setCardVisibility(moves, did, rkey, cid, fewest, by);
  const before = held === undefined ? recordLevel : stricter(recordLevel, held.level);
  // The level it already has counts too: a wider one asked for before it may still be on its way.
  const narrowing = asked !== "public" && (open.copy !== undefined || !narrows(asked, before));
  // An opening the member gave up, that got no answer, may still land while the repo's head is the one it was built on.
  // Nothing they choose for fewer people is saved before that is over, and till then nobody else is shown the card.
  const mayLand = asked !== "public" && open.copy === undefined && (await narrowings.sentOn(did)) === open.head;
  if (mayLand && !narrowing) {
    if (held === undefined) await narrowings.update(did, await record({ level: before }), { state: "conflict" });
    if (moves.behind === true) return { ok: false, reason: "pds_unreachable" };
    const moved = await moveHead(open.repo, did, open);
    if (moved.ok && moved.nothing === true) return { ok: false, reason: "failed" };
    if (!moved.ok && moved.reason !== "conflict") return moved;
    return setCardVisibility(moves, did, rkey, cid, level, by);
  }
  let change: Narrowing | null | undefined;
  if (narrowing && by === "retry" && held !== undefined) {
    const source = open.copy?.cid ?? held.sourceCid;
    change = source === held.sourceCid ? held : await narrowings.update(did, held, { sourceCid: source });
    if (change === null) return { ok: false, reason: "conflict" };
  } else if (narrowing) change = await record({ level: asked });
  // Asking for more people: until that is done the card stays as it was, and a failure leaves it to the member.
  // A card that only follows its page goes on with it, or back, on the next try.
  else if (by === "page" && (row === undefined || row.state === "finished" || row.withPage)) change = row;
  // Everyone is shown it already, so there is nothing to hold them to.
  else if (row?.state === "finished" && before === "public" && open.copy !== undefined) change = row;
  // So does one the member left as open as the page. `moving`, so that the next try goes on with it: a change that only
  // waits to be seen (`settling`) would take the card's public copy for somebody else's.
  else if (by === "page" && row !== undefined && row.state !== "conflict" && asOpenAsPage(row)) {
    change = row.state === "moving" ? row : await narrowings.update(did, row, { state: "moving" });
    if (change === null) return { ok: false, reason: "conflict" };
  } else if (row !== undefined && row.state !== "conflict") {
    change = await narrowings.update(did, row, { state: "conflict" });
    if (change === null) return { ok: false, reason: "conflict" };
  } else change = row;

  if (!(await moves.withdraw(did))) return { ok: false, reason: "pds_unreachable" };
  // After the change is recorded, so the card is hidden whatever stops this, and before the first copy is written.
  const leaves = asked !== "public" && open.copy !== undefined;
  if (leaves && !opensNone && closed.entries.length === 0 && open.page !== null && !namesLevel(open.page)) {
    const { record: named } = withVisibility(pageLevel, open.page, now);
    const written = await commit(open.repo, did, open.head, [
      { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: named },
    ]);
    return written.ok ? setCardVisibility(moves, did, rkey, cid, level, by) : written;
  }
  const placed =
    keep === undefined
      ? await copyInto(moves, did, rkey, { from, to, copy: from.copy as Copy, level, now })
      : await relevel(did, to, keep, level, now, from.copy !== undefined);
  if (!placed.ok) {
    // A page with no room for the card has none on the next try either: the member has to make some.
    if (placed.reason === "page_invalid" && change !== undefined)
      await narrowings.update(did, change, { state: "conflict" });
    return placed;
  }
  if (from.copy !== undefined && (both || keep === undefined)) {
    const removed = await remove(did, rkey, from, from.copy, now);
    if (!removed.ok) return removed;
    if (asked !== "public") {
      const value = "value" in placed ? placed.value : keep?.value;
      const kept = await keepPrivate(stores, did, rkey, value, leveled(shown.entry, level), now);
      if (!kept.ok) {
        if (kept.reason === "two_versions" && change !== undefined)
          await narrowings.update(did, change, { state: "conflict" });
        return kept;
      }
    }
  } else if (narrowing) {
    if (moves.behind === true) return { ok: false, reason: "pds_unreachable" };
    const moved = await moveHead(open.repo, did, open);
    if (!moved.ok) return moved;
    if (moved.nothing === true && mayLand) return { ok: false, reason: "failed" };
  }
  if (!narrowing && change !== undefined) {
    // The index may still hold a public version from before; it stays hidden. All of them, when this wrote the card anew.
    if (asked === "public") {
      // A copy that is there at a revision by which it was seen gone is one of a repo that was put back. It is the one the
      // member opens, so nothing hides it any more.
      const putBack = keep !== undefined && change.rev !== null && open.rev !== undefined && open.rev <= change.rev;
      await narrowings.clear(did, change, putBack ? null : keep === undefined ? open.rev : undefined);
      change = undefined;
    } else change = await record({ level: asked });
  }
  if (placed.cid === null) return { ok: false, reason: "unconfirmed" };
  return {
    ok: true,
    cid: placed.cid,
    ...(level === null ? {} : { visibility: level }),
    ...(change === undefined ? {} : { narrowing: change }),
  };
}

/**
 * `setCardVisibility` for the member. A card others are shown now is held to a level for fewer people before the PDS is
 * asked, which may take long; it is let go of when it turns out not to be the card the member saw.
 */
export async function chooseCardVisibility(
  moves: CardMoves,
  did: Did,
  rkey: string,
  cid: string,
  level: Visibility | null,
  by: "member" | "choice",
): Promise<VisibilityChange> {
  const shown = level === null || by === "choice" ? undefined : await moves.shownLevel?.(did, rkey);
  if (level === null || shown === undefined || !narrows(shown, level))
    return setCardVisibility(moves, did, rkey, cid, level, by);
  const ask = { card: rkey, level, ownLevel: level, withPage: false, sourceCid: null };
  const hold = await holdTo(moves.narrowings, did, await moves.narrowings.of(did), ask);
  const result = await setCardVisibility(moves, did, rkey, cid, level, by);
  if (!result.ok && (result.reason === "conflict" || result.reason === "not_found"))
    await letGo(moves.narrowings, did, hold);
  return result;
}

/**
 * Moves a card whose level is not public, but which is still in the repo, to the space, so that what the member writes
 * next goes there. Finishes the card's own unfinished change, or follows its page. A card only the member can settle
 * is a conflict.
 */
export async function moveInside(
  moves: CardMoves,
  did: Did,
  rkey: string,
  cid: string,
): ReturnType<OwnedStores["moveInside"]> {
  const [recorded, page] = [await moves.narrowings.of(did), await moves.stores.public.loadPage(did)];
  if (!page.ok) return { ok: false, stopped: stoppedBy(page.failure) };
  const own = heldFor(recorded, rkey);
  if (own?.state === "conflict" || own?.deletes === true) return { ok: false, conflict: true };
  const entry = cardRefs(did, page.value).find((ref) => ref.rkey === rkey);
  const level = entry?.visibility === undefined ? null : readVisibility(entry);
  const result = await setCardVisibility(
    moves,
    did,
    rkey,
    cid,
    own === undefined ? level : own.ownLevel,
    own === undefined || own.withPage ? "page" : "retry",
  );
  if (result.ok) return { ok: true, cid: result.cid };
  const { reason } = result;
  return reason === "conflict" || reason === "two_versions" || reason === "not_found"
    ? { ok: false, conflict: true }
    : { ok: false, stopped: stoppedBy(reason) };
}
const stoppedBy = (reason: string) =>
  reason === "session_ended" || reason === "scope_missing" ? reason : "pds_unreachable";

/**
 * Takes away the public copy a move left behind of a card the member has now deleted. One they have two versions of
 * stays, as they deleted only the other; so does one another app changed since the move began, which is then theirs to
 * decide about and shown to nobody else.
 */
export async function dropLeftCopy(moves: CardMoves, did: Did, rkey: string): Promise<boolean> {
  const row = (await moves.narrowings.of(did)).find((each) => each.card === rkey);
  if (row?.state !== "moving") return true;
  const open = await sideOf(moves.stores, "public", did, rkey);
  if (!open.ok) return false;
  const { copy } = open.side;
  if (copy === undefined) return true;
  if (copy.cid !== row.sourceCid) return (await moves.narrowings.update(did, row, { state: "conflict" })) !== null;
  return (await remove(did, rkey, open.side, copy, moves.now())).ok;
}

/**
 * The page job's try at a deletion the member asked for (`row`), from both stores; true when nothing is left for another
 * try. Only the version they deleted goes. The PDS being away, or the sign-in having ended, leaves it for later. After a
 * refusal, or when the card is still there after the job's own unanswered try, it is the member's to answer.
 */
export async function finishDelete(moves: CardMoves, did: Did, row: Narrowing): Promise<boolean> {
  const { stores, narrowings } = moves;
  const ask = async () => (await narrowings.update(did, row, { state: "conflict" })) !== null;
  const later = (reason: string): Promise<boolean> => (mayPass(reason) ? Promise.resolve(false) : ask());
  // First, or an opening that lands after this looked brings the card back.
  if (!(await endLateWrites(stores.public, narrowings, did, moves.behind)).ok) return false;
  const open = await sideOf(stores, "public", did, row.card);
  if (!open.ok) return later(open.reason);
  const closed = await sideOf(stores, "private", did, row.card);
  // A grant without the space permission cannot tell whether the card is there, unless it is seen in the repo.
  if (!closed.ok && (closed.reason !== "scope_missing" || open.side.copy === undefined)) return later(closed.reason);
  const sides = [open.side, ...(closed.ok ? [closed.side] : [])].flatMap((side) =>
    side.copy === undefined ? [] : [{ side, copy: side.copy }],
  );
  const [first, second] = sides;
  if (first !== undefined) {
    const known = row.sourceCid !== null && sides.some(({ copy }) => copy.cid === row.sourceCid);
    if (!known || (second !== undefined && !(await sameCard(stores, moves.files, did, first.copy, second.copy))))
      return ask();
  }
  let last: Narrowing | null = row;
  for (const { side, copy } of sides) {
    // Before the commit: whatever stops this, the next try only looks.
    last = await narrowings.update(did, row, { sourceCid: null, unsent: undefined });
    if (last === null) return false;
    const removed = await remove(did, row.card, side, copy, moves.now());
    if (removed.ok) continue;
    if (removed.reason === "unconfirmed") return false;
    if (removed.reason !== "conflict" && !mayPass(removed.reason)) return ask();
    // Nothing was written, so this try does not count.
    await narrowings.update(did, row, { sourceCid: row.sourceCid });
    return false;
  }
  return (await narrowings.update(did, last, { state: "settling" })) !== null;
}

/** Every write of each change in `done` has landed, at the PDS and in the audiences' spaces. */
export async function landed(narrowings: Narrowings, did: Did, done: readonly Narrowing[]): Promise<void> {
  for (const change of done) await narrowings.update(did, change, { state: "settling" });
}

/**
 * The cards the repo's page names and the repo still holds, readable or not: each has to move when the page closes. A
 * card is absent only when the repo says so for its own key.
 */
async function cardsInRepo(repo: CardRepo, did: Did, page: unknown) {
  const entries = (page as { cards?: unknown } | null)?.cards ?? [];
  const listed = await repo.listRecords(did, CARD_COLLECTION);
  if (!Array.isArray(entries) || !listed.ok) return { ok: false as const };
  const cids = new Map(listed.records.map((record) => [record.rkey, record.cid]));
  const cards = new Map<string, { rkey: string; cid: string | null; visibility?: Visibility }>();
  for (const entry of entries as readonly (Entry | null)[]) {
    const ref = typeof entry?.uri === "string" ? cardRef(did, entry.uri) : undefined;
    if (ref === undefined || cards.has(ref.rkey)) continue;
    let cid = cids.get(ref.rkey) ?? null;
    if (cid === null) {
      const card = await repo.loadCard(did, ref.rkey);
      if (!card.ok && card.failure !== "not_found") return { ok: false as const };
      if (!card.ok) continue;
      cid = card.cid;
    }
    const level = entry?.visibility === undefined ? {} : { visibility: readVisibility(entry) };
    cards.set(ref.rkey, { rkey: ref.rkey, cid, ...level });
  }
  return { ok: true as const, cards: [...cards.values()] };
}

/**
 * How much card JSON goes in one batch. @atproto/pds 0.6.0 takes 1 MB and 200 writes in one `applyWrites`; a page names at
 * most 100 cards (`sh.unset.actor.page`).
 */
const BATCH_BYTES = 500_000;

/** A store as a batch found it: its head, read before the rest, its page, and every card it holds. */
async function wholeSide(repo: CardRepo, did: Did) {
  const head = await repo.latestCommit(did);
  if (!head.ok) return undefined;
  const [page, listed] = await Promise.all([repo.loadPage(did), repo.listRecords(did, CARD_COLLECTION)]);
  if (!page.ok || !listed.ok) return undefined;
  const cards = new Map(listed.records.map((record) => [record.rkey, record]));
  return { head: head.cid, page: page.value, entries: entriesOf(did, page.value, "").entries, cards };
}

type Closing = {
  readonly rkey: string;
  readonly level: Visibility | null;
  readonly asked: Visibility;
  readonly value: Entry;
  readonly cid: string;
  readonly entry: Entry;
  readonly copied: boolean;
  readonly over: string | undefined;
};

/**
 * The cards of `cards` that can leave the repo together, up to `BATCH_BYTES`. The others go one by one
 * (`setCardVisibility`): one with pictures of the member's, one whose copies differ, and one with a change of its own.
 */
function closable(
  did: Did,
  cards: readonly { readonly rkey: string; readonly visibility?: Visibility }[],
  open: NonNullable<Awaited<ReturnType<typeof wholeSide>>>,
  closed: NonNullable<Awaited<ReturnType<typeof wholeSide>>>,
  recorded: readonly Narrowing[],
): readonly Closing[] {
  const pageLevel = readVisibility(heldPage(did, open.page, recorded));
  const picked: Closing[] = [];
  let bytes = 0;
  for (const { rkey, visibility } of cards) {
    const source = open.cards.get(rkey);
    const { at } = entriesOf(did, open.page, rkey);
    const level = fewestOf(did, rkey, visibility ?? null, [...open.entries, ...closed.entries]);
    const asked = cardVisibility(pageLevel, level ?? undefined);
    const row = recorded.find((each) => each.card === rkey);
    if (source === undefined || at === undefined || asked === "public") continue;
    if (row !== undefined && holds(row) && (!row.withPage || row.state === "conflict")) continue;
    if (typeof source.value !== "object" || source.value === null) continue;
    const value = source.value as Entry;
    if (namedImages(value.content).some(({ uri }) => uri.startsWith(imageUri(did, "")))) continue;
    const copy = closed.cards.get(rkey);
    if (copy !== undefined && !isDeepStrictEqual(copy.value, value)) continue;
    bytes += Buffer.byteLength(JSON.stringify(value));
    if (bytes > BATCH_BYTES) break;
    const place = entriesOf(did, closed.page, rkey).at;
    const entry = leveled((place === undefined ? open.entries[at] : closed.entries[place]) as Entry, level);
    const over = overDeletion(row);
    picked.push({ rkey, level, asked, value, cid: source.cid, entry, copied: copy !== undefined, over });
  }
  return picked;
}

/**
 * Moves the cards that a page closed to fewer people takes out of the repo, all in one commit, so other apps stop finding
 * them at the same moment. The order is a single card's: each change on record, every private copy written, only then the
 * public records deleted, and the private copies looked at again. `tried`: the cards it
 * dealt with, `left` of which are not through; with none tried, no batch was possible and each card goes by itself.
 */
async function closeTogether(
  { stores, narrowings, now: time }: CardMoves,
  did: Did,
  cards: readonly { readonly rkey: string; readonly visibility?: Visibility }[],
): Promise<{ readonly tried: readonly string[]; readonly moved: readonly Narrowing[]; readonly left: number }> {
  const none = { tried: [], moved: [], left: 0 };
  if (cards.length < 2) return none;
  const [open, closed] = await Promise.all([wholeSide(stores.public, did), wholeSide(stores.private, did)]);
  // A page that never named its level gets it written before its first card leaves (`setCardVisibility`).
  if (open === undefined || closed === undefined || open.page === null || !namesLevel(open.page)) return none;
  const picked = closable(did, cards, open, closed, await narrowings.of(did));
  if (picked.length < 2) return none;
  const now = time();
  let entries = closed.entries;
  for (const { rkey, entry } of picked)
    entries = placedAt(entries, entriesOf(did, { cards: entries }, rkey).at ?? UNLISTED, entry);
  const changed = picked.map(({ entry }) => entry);
  const privatePage = withEntries(closed.page, entries, now, changed);
  const gone = new Set(picked.map(({ rkey }) => entriesOf(did, open.page, rkey).at));
  const publicPageLeft = withEntries(
    open.page,
    open.entries.filter((_, index) => !gone.has(index)),
    now,
  );
  if (privatePage === null || publicPageLeft === null) return none;

  const tried = picked.map(({ rkey }) => rkey);
  const changes = new Map<string, Narrowing>();
  for (const { rkey, asked, level, cid, over } of picked)
    changes.set(
      rkey,
      await narrowings.begin(did, { card: rkey, level: asked, ownLevel: level, withPage: true, sourceCid: cid }, over),
    );
  // Refused as it stands, each card is tried by itself. With no answer, or no turn left, all of them wait.
  const stopped = (reason: StoreFailure | "conflict" | "unconfirmed") =>
    reason === "conflict" || reason === "failed" ? none : { tried, moved: [], left: tried.length };

  const copied = await commit(stores.private, did, closed.head, [
    ...picked.flatMap(({ rkey, value, copied: there }): DocumentWrite[] =>
      there ? [] : [{ op: "create", collection: CARD_COLLECTION, rkey, record: value }],
    ),
    pageWrite({ name: "private", page: closed.page }, privatePage),
  ]);
  if (!copied.ok) return stopped(copied.reason);
  const removed = await commit(stores.public, did, open.head, [
    ...picked.map(({ rkey }) => ({ op: "delete", collection: CARD_COLLECTION, rkey }) as const),
    { op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: publicPageLeft },
  ]);
  if (!removed.ok) return stopped(removed.reason);

  const after = await wholeSide(stores.private, did);
  let left = 0;
  for (const { rkey, value, entry } of picked) {
    if (after?.cards.has(rkey) === true && entriesOf(did, after.page, rkey).at !== undefined) continue;
    const kept = await keepPrivate(stores, did, rkey, value, entry, now);
    if (kept.ok) continue;
    const change = changes.get(rkey);
    changes.delete(rkey);
    if (kept.reason !== "two_versions") left += 1;
    else if (change !== undefined) await narrowings.update(did, change, { state: "conflict" });
  }
  return { tried, moved: [...changes.values()], left };
}

/**
 * How many cards wait for the member's choice while the repo still has a copy of them, which anyone can read outside
 * Unset. Nothing tries these again. All that wait, when the repo cannot say.
 */
export async function undecidedCards({ stores, narrowings }: CardMoves, did: Did): Promise<number> {
  const waiting = (await narrowings.of(did)).filter(
    // A record key has no slash; the rows that are for no card have one (narrowing.ts).
    ({ card, state }) => state === "conflict" && card !== WHOLE_PAGE && !card.includes("/"),
  );
  if (waiting.length === 0) return 0;
  const listed = await stores.public.listRecords(did, CARD_COLLECTION);
  if (!listed.ok) return waiting.length;
  const inRepo = new Set(listed.records.map(({ rkey }) => rkey));
  return waiting.filter(({ card }) => inRepo.has(card)).length;
}

/** Whether only the page keeps the card from everyone: its own level, as asked for, is the page's or everyone. */
const asOpenAsPage = (change: Narrowing): boolean =>
  change.deletes !== true && (change.ownLevel === null || change.ownLevel === "public");
/** Whether a retry of `change` puts the card where its page is by now, which may be for more people. */
export const followsPage = (change: Narrowing): boolean => change.withPage || asOpenAsPage(change);
const ownLevelOf = ({ ownLevel }: Narrowing) => (ownLevel === null ? {} : { visibility: ownLevel });

/**
 * After the page's own level changed, moves every card whose place no longer matches its level, and holds a card that
 * goes with its page to the page's level now, if that is for more people. `unmoved` counts those that could not be, which
 * the page job tries again; `moved` holds the changes to fewer people that are done. A card the member is still changing
 * to a level of its own, or has two versions of, is left to that; so is one in `tried`.
 * Only a page that names its level opens any card (visibility.ts `cardsLevel`).
 * `mayOpen` is asked before anything goes to more people, and again right before a card is public; `waiting` counts what
 * it kept back.
 */
export async function rehomeCards(
  moves: CardMoves,
  did: Did,
  tried: ReadonlySet<string>,
  mayOpen: () => Promise<boolean>,
): Promise<{ readonly unmoved: number; readonly moved: readonly Narrowing[]; readonly waiting: number }> {
  const { stores, narrowings } = moves;
  const page = await stores.public.loadPage(did);
  if (!page.ok) return { unmoved: 1, moved: [], waiting: 0 };
  const recorded = await narrowings.of(did);
  const level = readVisibility(heldPage(did, page.value, recorded));
  const held = new Map(recorded.filter(holds).map((each) => [each.card, each]));
  const [open, closed] = await Promise.all([
    cardsInRepo(stores.public, did, page.value),
    readOwnedDocuments(stores.private, did),
  ]);
  const inRepo = (open.ok ? open.cards : []).map((card) => ({ ...card, place: "public" }));
  const inSpace = (closed.ok ? closed.cards : []).map((card) => ({ ...card, place: "private" }));
  const misplaced = new Map<string, (typeof inRepo)[number]>();
  const behind: { readonly change: Narrowing; readonly level: Visibility }[] = [];
  for (const found of [...inRepo, ...inSpace]) {
    const change = held.get(found.rkey);
    if (tried.has(found.rkey) || change?.state === "conflict") continue;
    if (change !== undefined && !change.withPage && !asOpenAsPage(change)) continue;
    const { visibility: _written, ...place } = found;
    // What the member asked for last, though the page may still name the level before it.
    const card = change === undefined || change.withPage ? found : { ...place, ...ownLevelOf(change) };
    const asked = cardVisibility(level, card.visibility);
    // A card its page closed, on a page that opened again before the card had moved, is let go of too.
    const waiting = card.place === "private" || change !== undefined;
    if (asked === "public" ? waiting && namesLevel(page.value) : card.place === "public")
      misplaced.set(card.rkey, card);
    // In its place, but held to the level its page had before. Its own entry still keeps it to fewer people.
    else if (
      change !== undefined &&
      !misplaced.has(card.rkey) &&
      namesLevel(page.value) &&
      narrows(asked, change.level)
    )
      behind.push({ change, level: asked });
  }
  let unmoved = (open.ok ? 0 : 1) + (closed.ok ? 0 : 1);
  let waiting = 0;
  const moved: Narrowing[] = [];
  // Nothing of theirs is left to write: the caller publishes the audiences' copies by the changes as they are now.
  for (const { change, level: now } of behind) {
    if (!(await mayOpen())) {
      waiting += 1;
      continue;
    }
    const followed = !moves.held()
      ? null
      : await narrowings.update(did, change, { level: now }).catch((error: unknown) => {
          if (moves.held()) throw error;
          return null;
        });
    if (followed === null) unmoved += 1;
  }
  if (misplaced.size > 0 && !(await moves.expect(did))) return { unmoved: unmoved + misplaced.size, moved, waiting };
  // Those that close first, together; the others one at a time, as each move swaps on both stores' heads, which the one
  // before it changed. The audiences' copies are already withdrawn, or hold no more than the page let them.
  const withdrawn: CardMoves = { ...moves, withdraw: () => Promise.resolve(true) };
  try {
    while (moves.held()) {
      const leaving = [...misplaced.values()].filter(
        (card) => card.place === "public" && cardVisibility(level, card.visibility) !== "public",
      );
      const together = await closeTogether(withdrawn, did, leaving);
      if (together.tried.length === 0) break;
      for (const rkey of together.tried) misplaced.delete(rkey);
      moved.push(...together.moved);
      unmoved += together.left;
    }
  } catch (error) {
    if (moves.held()) throw error;
  }
  for (const card of misplaced.values()) {
    if (cardVisibility(level, card.visibility) === "public" && !(await mayOpen())) {
      waiting += 1;
      continue;
    }
    let refused = false;
    const opening = { ...withdrawn, mayOpen: async () => !(refused = !(await mayOpen())) };
    // Once the turn is over the cards left are the page job's, which takes a turn of its own.
    const result = !moves.held()
      ? undefined
      : await setCardVisibility(opening, did, card.rkey, card.cid, card.visibility ?? null, "page").catch(
          (error: unknown) => {
            if (moves.held()) throw error;
            return undefined;
          },
        );
    if (refused) waiting += 1;
    else if (result === undefined) unmoved += 1;
    else if (!result.ok) unmoved += result.reason === "two_versions" ? 0 : 1;
    else if (result.narrowing !== undefined) moved.push(result.narrowing);
  }
  return { unmoved, moved, waiting };
}
