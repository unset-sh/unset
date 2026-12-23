// A library picture is in the public repo only while a public card there shows it (docs/domains.md, "Pictures of a moved
// card"). A save that deletes the card, or takes the picture off it, leaves the record behind, and so does a card that
// moves to the member's personal space; this moves the picture there. Nothing else takes a picture from the repo but the
// member's own deletion of it. It goes by what the two stores hold and not by what was saved, so a try that ended half
// way is simply made again: the change records what it owes before it writes (copies.ts), and the page job carries that
// out. The space and the repo share no commit, so another app can still delete the copy after it was seen here.
import { imageUri, namedImages, renamedCard, stillNames } from "../../shared/documents/card-pictures.ts";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import { heldFor, pictureRow } from "../../shared/documents/narrowing.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { CARD_COLLECTION, parsedCard } from "../../shared/documents/public-page.ts";
import { ownerCardBody } from "../../shared/records/card-kinds.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { CardMoves, Stores } from "./card-visibility.ts";
import { fileOf } from "./pictures.ts";

type Card = Readonly<Record<string, unknown>>;
const cardOf = (value: unknown): Card | undefined =>
  typeof value === "object" && value !== null ? (value as Card) : undefined;

/**
 * How a try ended. `later`: something is left for another one. `permission`: the sign-in may not write to the space, so
 * only the next one can go on. `unproven`: how many pictures no card shows stayed since the space is not known to have them.
 */
export type LooseMoved = {
  readonly ended: "done" | "later" | "permission";
  readonly unproven: number;
};

/** How long one try goes on beginning with pictures after its first: the member may be waiting for the save it follows. */
const BEGIN_MS = 5_000;
/** @atproto/pds 0.6.0 takes 200 writes in one `applyWrites`. */
const AT_ONCE = 100;
/** How many commits one try makes to private cards: an app that keeps writing an old address back must not hold it up. */
const MOST_READDRESSED = 10;

type Loose = { readonly record: ListedRecord; readonly file: string; readonly uri: string };
type Stored = {
  readonly head: string;
  readonly images: readonly ListedRecord[];
  readonly cards: readonly ListedRecord[];
};

/**
 * The head, read before the records, so that a commit swapped on it is refused once either changed. A list that does not
 * say it ended is a failure: what is not on it would be taken for gone.
 */
async function readStore(repo: CardRepo, did: Did) {
  const head = await repo.latestCommit(did);
  if (!head.ok) return head;
  const [images, cards] = await Promise.all([
    repo.listRecords(did, IMAGE_COLLECTION, undefined, true),
    repo.listRecords(did, CARD_COLLECTION, undefined, true),
  ]);
  if (!images.ok) return images;
  if (!cards.ok) return cards;
  return { ok: true as const, head: head.cid, images: images.records, cards: cards.records };
}

/** An address of a library picture, whoever's: the owner, then the key. */
const ADDRESS = new RegExp(`at://([^/\\s"]+)/${RegExp.escape(IMAGE_COLLECTION)}/([A-Za-z0-9._:~-]+)`, "g");
const ANY_KEY = new RegExp(`/${RegExp.escape(IMAGE_COLLECTION)}/([A-Za-z0-9._:~-]+)`, "g");

/** Whether this version knows every part of the card, so that a picture of the member's is named by its address in full. */
function isKnown(card: Card): boolean {
  const record = parsedCard(card);
  return record !== undefined && ownerCardBody(record).kind !== "unknown";
}

/**
 * The key of each picture of `did`'s that `cards` name, wherever their address stands. A card of a kind this version does
 * not know can name one in any way, so any address counts there. Undefined when one of them cannot be read.
 */
function namedAnywhere(did: Did, cards: readonly ListedRecord[]): ReadonlySet<string> | undefined {
  const keys = new Set<string>();
  for (const { value } of cards) {
    const card = cardOf(value);
    if (card === undefined) return undefined;
    const text = JSON.stringify(card);
    if (isKnown(card)) {
      for (const [, owner, key] of text.matchAll(ADDRESS)) if (owner === did) keys.add(key as string);
    } else for (const [, key] of text.matchAll(ANY_KEY)) keys.add(key as string);
  }
  return keys;
}

type Narrowed = Pick<CardMoves["narrowings"], "of">;

/**
 * The pictures of the repo `open` that none of its cards shows, `broken` those whose record names no file that could be
 * kept. Undefined when a card cannot be read.
 */
async function looseIn(narrowings: Narrowed, did: Did, open: Pick<Stored, "images" | "cards">) {
  const [found, broken]: [Loose[], string[]] = [[], []];
  if (open.images.length === 0) return { found, broken };
  const shown = namedAnywhere(did, open.cards);
  if (shown === undefined) return undefined;
  const recorded = await narrowings.of(did);
  for (const record of open.images) {
    if (shown.has(record.rkey)) continue;
    const [file, uri] = [fileOf(record)?.file, imageUri(did, record.rkey)];
    if (file === undefined) broken.push(uri);
    // One the member is deleting goes from both stores with its own deletion (picture-deletion.ts).
    else if (heldFor(recorded, pictureRow(file)) === undefined) found.push({ record, file, uri });
  }
  return { found, broken };
}

/** Whether the repo has a picture no public card shows; undefined when that cannot be told now. */
export async function hasLoosePictures(
  { stores, narrowings }: { readonly stores: Pick<Stores, "public">; readonly narrowings: Narrowed },
  did: Did,
): Promise<boolean | undefined> {
  const open = await readStore(stores.public, did);
  const loose = open.ok ? await looseIn(narrowings, did, open) : undefined;
  return loose === undefined ? undefined : loose.found.length + loose.broken.length > 0;
}

/** The space's record of the same file: under the picture's own key, else, when another picture has that key, any. */
function copyOf({ record, file }: Loose, closed: Stored): ListedRecord | undefined {
  const own = closed.images.find((each) => each.rkey === record.rkey);
  return own === undefined || fileOf(own)?.file === file
    ? own
    : closed.images.find((each) => fileOf(each)?.file === file);
}

/**
 * Each private card that names a picture of `loose` by its address in the repo while the copy has another, with the copy's
 * instead. `stuck`: the pictures a card would go on naming, name twice, or not hold.
 */
function readdressed(did: Did, loose: readonly Loose[], closed: Stored) {
  const writes: DocumentWrite[] = [];
  const stuck = new Set<string>();
  for (const { rkey, value } of closed.cards) {
    const card = cardOf(value);
    const uses = namedImages(card?.content);
    const moved = new Map(
      loose.flatMap((each) => {
        const named = uses.filter((use) => use.uri === each.uri);
        // One that means another version of the picture shows nothing wherever that is.
        if (named.length === 0 || !named.every((use) => use.cid === each.record.cid)) return [];
        const copy = copyOf(each, closed);
        const to = copy === undefined ? undefined : { uri: imageUri(did, copy.rkey), cid: copy.cid };
        return to === undefined || (to.uri === each.uri && to.cid === each.record.cid) ? [] : [[each.uri, to] as const];
      }),
    );
    if (card === undefined || moved.size === 0) continue;
    const next = renamedCard(card, moved);
    const after = namedImages(next?.content).map(({ uri }) => uri);
    const still = [...moved].filter(([uri, to]) => uri !== to.uri && stillNames(next?.content, uri));
    const twice = new Set(after).size < new Set(uses.map(({ uri }) => uri)).size;
    if (next === undefined || still.length > 0 || twice) for (const uri of moved.keys()) stuck.add(uri);
    else writes.push({ op: "update", collection: CARD_COLLECTION, rkey, record: next });
  }
  return { writes, stuck };
}

/**
 * Moves each picture no public card names out of the member's repo, once its copy in the space was read back whole. The
 * space is read again before each commit to it, so no commit carries what another app has changed since.
 */
export async function moveLoosePictures(
  {
    stores,
    files,
    narrowings,
  }: Pick<CardMoves, "stores" | "files"> & {
    readonly narrowings: Narrowed;
  },
  did: Did,
  now: () => number = () => performance.now(),
): Promise<LooseMoved> {
  /** The pictures that stay in the repo for now, by address. */
  const unproven = new Set<string>();
  const end = (ended: LooseMoved["ended"]): LooseMoved => ({ ended, unproven: unproven.size });
  const stopped = (failure: string) => {
    if (failure !== "scope_missing") return end("later");
    for (const { uri } of loose) unproven.add(uri);
    return end("permission");
  };
  let loose: readonly Loose[] = [];

  const open = await readStore(stores.public, did);
  if (!open.ok) return stopped(open.failure);
  const inRepo = await looseIn(narrowings, did, open);
  if (inRepo === undefined) return end("later");
  const { found, broken } = inRepo;
  for (const uri of broken) unproven.add(uri);
  if (found.length === 0) return end(unproven.size === 0 ? "done" : "later");

  // From here on, as reading long lists must not take the time of every try.
  const began = now();
  // Each try begins with another one, so that one which takes all of its time does not keep the others here.
  const first = Math.floor(began) % found.length;
  loose = [...found.slice(first), ...found.slice(0, first)];
  const late = () => now() - began > BEGIN_MS;
  const copied = new Set<string>();
  /** Sends the public file to the space: what the server kept of it, or why it did not. */
  const send = async ({ record }: Loose) => {
    const bytes = await files.read("public", did, record.rkey, record.cid);
    return bytes === undefined ? undefined : stores.private.uploadPicture(did, bytes);
  };
  let readdressings = 0;
  let postponed = false;
  for (;;) {
    const closed = await readStore(stores.private, did);
    if (!closed.ok) return stopped(closed.failure);
    const staying = () => loose.filter(({ uri }) => !unproven.has(uri));

    const creates: DocumentWrite[] = [];
    const missing = staying().filter((each) => copyOf(each, closed) === undefined);
    for (const each of missing) {
      const { record, file, uri } = each;
      if (copied.has(uri)) {
        unproven.add(uri);
        continue;
      }
      if (postponed || creates.length === AT_ONCE || (copied.size > 0 && late())) {
        postponed = true;
        break;
      }
      copied.add(uri);
      const sent = await send(each);
      if (sent !== undefined && "failure" in sent && sent.failure === "scope_missing") return stopped(sent.failure);
      if (sent?.ok !== true || sent.file.ref.$link !== file) {
        // One that cannot be kept now does not keep the others in the repo.
        unproven.add(uri);
        continue;
      }
      // Under its own key, so that its address still finds it.
      const taken = closed.images.some((each) => each.rkey === record.rkey);
      const rkey = taken ? stores.private.allocateRkey() : record.rkey;
      const copy = { ...(record.value as Card), image: sent.file };
      creates.push({ op: "create", collection: IMAGE_COLLECTION, rkey, record: copy });
    }
    if (creates.length > 0) {
      const written = await stores.private.applyWrites(did, creates, closed.head);
      if (!written.ok) return stopped(written.failure);
      continue;
    }

    const kept = staying().filter((each) => copyOf(each, closed) !== undefined);
    const { writes, stuck } = readdressed(did, kept, closed);
    for (const uri of stuck) unproven.add(uri);
    if (writes.length > 0) {
      readdressings += 1;
      if (readdressings > MOST_READDRESSED) return end("later");
      const written = await stores.private.applyWrites(did, writes.slice(0, AT_ONCE), closed.head);
      if (!written.ok) return stopped(written.failure);
      continue;
    }

    const deletes: DocumentWrite[] = [];
    for (const [at, each] of staying()
      .filter((one) => kept.includes(one))
      .entries()) {
      if (deletes.length === AT_ONCE || (at > 0 && late())) {
        postponed = true;
        break;
      }
      const copy = copyOf(each, closed) as ListedRecord;
      // Answered only when the space has the very file the record names, and that is the one the repo's names.
      const isThere = async () => (await files.read("private", did, copy.rkey, copy.cid)) !== undefined;
      // A record without its file, as an account that moved can have, takes the file as soon as it is sent
      // (@atproto/pds 0.6.0 com.atproto.repo.uploadBlob).
      if (!(await isThere()) && !((await send(each))?.ok === true && (await isThere()))) unproven.add(each.uri);
      else deletes.push({ op: "delete", collection: IMAGE_COLLECTION, rkey: each.record.rkey });
    }
    if (deletes.length > 0) {
      const written = await stores.public.applyWrites(did, deletes, open.head);
      if (!written.ok) return end("later");
    }
    return end(postponed || unproven.size > 0 ? "later" : "done");
  }
}
