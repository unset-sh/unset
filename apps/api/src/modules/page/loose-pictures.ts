// A library picture is in the public repo only while a public card there shows it (docs/domains.md, "Pictures of a moved
// card"). A save that deletes the card, or takes the picture off it, leaves the record behind, and so does a card that
// moves to the member's personal space; this moves the picture there. Nothing else takes a picture from the repo but the
// member's own deletion of it. It goes by what the two stores hold and not by what was saved, so a try that ended half
// way is simply made again: the change records what it owes before it writes (copies.ts), and the page job carries that
// out. The space and the repo share no commit, so another app can still delete the copy after it was seen here.
import { imageUri, namedImages, renamedCard, shownImages, stillNames } from "../../shared/documents/card-pictures.ts";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import { heldFor, pictureRow } from "../../shared/documents/narrowing.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { CARD_COLLECTION, parsedCard } from "../../shared/documents/public-page.ts";
import { ownerCardBody } from "../../shared/records/card-kinds.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import type { CardMoves, Stores } from "./card-visibility.ts";
import { fileOf } from "./pictures.ts";

type Card = Readonly<Record<string, unknown>>;
const cardOf = (value: unknown): Card | undefined =>
  typeof value === "object" && value !== null ? (value as Card) : undefined;

/**
 * How a try ended. `later`: something is left for another one. `permission`: the sign-in may not write to the space, so
 * only the next one can go on. `unproven`: how many pictures stayed that no card is known to show, since the space is not
 * known to have them or a card this version does not know may show them. `stays`: how many no try can move, as unset
 * cannot keep them: another app stored them larger than the largest picture, or in another form. Every later try finds
 * them again, so that the member is told of them for as long as they are there. `unfit`: the files of those whose record
 * did not say so, by blob CID, for `loosePictures` to know them without reading them. `unread`: those of them that this
 * try could not read. The verdict is the last thing we really saw, and the next good read ends it.
 */
export type LooseMoved = LastTry & {
  readonly ended: "done" | "later" | "permission";
  readonly unproven: number;
  readonly stays: number;
};
export type LastTry = { readonly unfit: readonly string[]; readonly unread: readonly string[] };

/** Where the member can delete the pictures that stay: in their pictures, only with the app that added them, or some each. */
export type PicturesStay = "listed" | "unlisted" | "both";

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

/** An address of a library picture, or the end of one: whose, where it says so, and its key. */
const ANY_ADDRESS = new RegExp(`(?:at://([^/\\s"]+))?/${RegExp.escape(IMAGE_COLLECTION)}/([A-Za-z0-9._:~-]+)`, "g");

/** Whether this version knows every part of the card, so that it can tell which pictures the card shows. */
function isKnown(card: Card): boolean {
  const record = parsedCard(card);
  return record !== undefined && ownerCardBody(record).kind !== "unknown";
}

/**
 * Whether one of `cards` shows a picture of `did`'s: at the version it names, as another picture can have the address by
 * now. `unsure`: a card of a kind this version does not know has its key, and can mean it in any way. An address that is
 * another account's in full is not it. Undefined when one of them cannot be read.
 */
function showing(
  did: Did,
  cards: readonly ListedRecord[],
): ((picture: ListedRecord) => "shown" | "unsure" | "loose") | undefined {
  const versions = new Set<string>();
  const keys = new Set<string>();
  for (const { value } of cards) {
    const card = cardOf(value);
    if (card === undefined) return undefined;
    const known = isKnown(card);
    for (const { uri, cid } of known ? shownImages(card.content) : namedImages(card)) versions.add(`${uri} ${cid}`);
    if (known) continue;
    for (const [, owner, key] of JSON.stringify(card).matchAll(ANY_ADDRESS)) {
      const account = owner === undefined ? undefined : parseDid(owner);
      if (!account || account === did) keys.add(key as string);
    }
  }
  return ({ rkey, cid }) => {
    if (versions.has(`${imageUri(did, rkey)} ${cid}`)) return "shown";
    return keys.has(rkey) ? "unsure" : "loose";
  };
}

type Narrowed = Pick<CardMoves["narrowings"], "of">;

/**
 * The pictures of the repo `open` that none of its cards is known to show. `unsure`: the addresses of those that a card may
 * show after all. `stays`: how many name no file unset could keep. Undefined when a card cannot be read.
 */
async function looseIn(narrowings: Narrowed, did: Did, open: Pick<Stored, "images" | "cards">) {
  const [found, unsure]: [Loose[], string[]] = [[], []];
  let stays = 0;
  if (open.images.length === 0) return { found, unsure, stays };
  const shown = showing(did, open.cards);
  if (shown === undefined) return undefined;
  const recorded = await narrowings.of(did);
  for (const record of open.images) {
    const is = shown(record);
    if (is === "shown") continue;
    const [file, uri] = [fileOf(record)?.file, imageUri(did, record.rkey)];
    // One the member is deleting goes from both stores with its own deletion (picture-deletion.ts).
    if (file !== undefined && heldFor(recorded, pictureRow(file)) !== undefined) continue;
    if (file === undefined) stays += 1;
    else if (is === "unsure") unsure.push(uri);
    else found.push({ record, file, uri });
  }
  return { found, unsure, stays };
}

/**
 * Whether the repo has pictures no public card is known to show: `moves` for those a try takes out of it, `stays` for
 * those none can, `unfit` among them as the last try found them, and whether the member's pictures list them: a record
 * that itself says it is none unset can keep is left out there. `retried`: one of those that stay was not read by the last
 * try. Undefined when that cannot be told now.
 */
export async function loosePictures(
  { stores, narrowings }: { readonly stores: Pick<Stores, "public">; readonly narrowings: Narrowed },
  did: Did,
  { unfit, unread }: LastTry = { unfit: [], unread: [] },
): Promise<{ readonly moves: boolean; readonly stays?: PicturesStay; readonly retried?: true } | undefined> {
  const open = await readStore(stores.public, did);
  const loose = open.ok ? await looseIn(narrowings, did, open) : undefined;
  if (loose === undefined) return undefined;
  const moving = loose.found.filter(({ file }) => !unfit.includes(file));
  const [listed, unlisted] = [loose.found.length > moving.length, loose.stays > 0];
  return {
    moves: moving.length + loose.unsure.length > 0,
    ...(listed || unlisted ? { stays: listed && unlisted ? "both" : listed ? "listed" : "unlisted" } : {}),
    ...(loose.found.some(({ file }) => unread.includes(file)) ? { retried: true } : {}),
  };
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
 * space is read again before each commit to it, so no commit carries what another app has changed since. `known`: the
 * `unfit` of the try before; each is read again, and one this try does not come to stays among them.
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
  known: readonly string[] = [],
  now: () => number = () => performance.now(),
): Promise<LooseMoved> {
  /** The pictures that stay in the repo for now, by address. */
  const unproven = new Set<string>();
  /** Those whose file was read and cannot be kept, by address. */
  const unfit = new Map<string, string>();
  const read = new Set<string>();
  let stays = 0;
  let unread = known;
  const end = (ended: LooseMoved["ended"]): LooseMoved => {
    const old = unread.filter((file) => !read.has(file));
    return {
      ended,
      unproven: unproven.size,
      stays: stays + unfit.size,
      unfit: [...new Set([...unfit.values(), ...old])],
      unread: old,
    };
  };
  /** Whether nothing is left once this try did all it could. */
  const rest = () => end(unproven.size + unfit.size + stays > 0 ? "later" : "done");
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
  const { found } = inRepo;
  for (const uri of inRepo.unsure) unproven.add(uri);
  ({ stays } = inRepo);
  unread = known.filter((each) => found.some(({ file }) => file === each));
  if (found.length === 0) return rest();

  // From here on, as reading long lists must not take the time of every try.
  const began = now();
  // Each try begins with another one, so that one which takes all of its time does not keep the others here.
  const first = Math.floor(began) % found.length;
  loose = [...found.slice(first), ...found.slice(0, first)];
  const late = () => now() - began > BEGIN_MS;
  const copied = new Set<string>();
  /** Sends the public file to the space: what the server kept of it, or why it did not. */
  const send = async ({ record, file, uri }: Loose) => {
    const bytes = await files.read("public", did, record.rkey, record.cid);
    if (bytes !== undefined) read.add(file);
    if (bytes === "unfit") {
      unfit.set(uri, file);
      return undefined;
    }
    return bytes === undefined ? undefined : stores.private.uploadPicture(did, bytes);
  };
  let readdressings = 0;
  let postponed = false;
  for (;;) {
    const closed = await readStore(stores.private, did);
    if (!closed.ok) return stopped(closed.failure);
    const staying = () => loose.filter(({ uri }) => !unproven.has(uri) && !unfit.has(uri));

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
      if (unfit.has(uri)) continue;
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
      const isThere = async () => typeof (await files.read("private", did, copy.rkey, copy.cid)) === "object";
      // A record without its file, as an account that moved can have, takes the file as soon as it is sent
      // (@atproto/pds 0.6.0 com.atproto.repo.uploadBlob).
      const proven = (await isThere()) || ((await send(each))?.ok === true && (await isThere()));
      if (unfit.has(each.uri)) continue;
      if (!proven) unproven.add(each.uri);
      else deletes.push({ op: "delete", collection: IMAGE_COLLECTION, rkey: each.record.rkey });
    }
    if (deletes.length > 0) {
      const written = await stores.public.applyWrites(did, deletes, open.head);
      if (!written.ok) return end("later");
    }
    return postponed ? end("later") : rest();
  }
}
