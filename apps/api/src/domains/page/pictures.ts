// The member's pictures page: every library image in their repo and personal space, read from the PDS each time, with
// the cards that use it. A picture is one file (blob CID) that may have a record in each store. Details in
// docs/domains.md.
import { markdownImageDestinations } from "../../shared/records/document.ts";
import { blobCid } from "@unset-sh/lexicons";
import { newImageRecord, parseImageRecord } from "../../shared/records/image.ts";
import type { Did } from "../identity/index.ts";
import type { CardRepo, ListedRecord } from "./card-repo.ts";
import type { DraftPictures } from "./own-documents.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "./page-commit.ts";
import { CARD_COLLECTION, type PublicRecordRead } from "./public-page.ts";
import { type Narrowing, type PictureEnd, pictureKeys } from "./narrowing.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";

export type Store = "public" | "private";
export type Stores = Readonly<Record<Store, CardRepo>>;

/** A card that shows the picture: its store, record key and kind (the last part of its content's $type). */
export type PictureUse = { readonly store: Store; readonly card: string; readonly kind: string };

/** One library image record of the picture: where it is, its key and the version a use names. */
export type PictureRecord = { readonly store: Store; readonly rkey: string; readonly cid: string };

export type Picture = {
  /** The file's blob CID, the same in every record of it. */
  readonly file: string;
  readonly width: number;
  readonly height: number;
  /** When its first record was made. */
  readonly createdAt: string;
  readonly records: readonly PictureRecord[];
  readonly uses: readonly PictureUse[];
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** An sh.unset.embed.defs#imageRef: an object whose `image` is a strong ref. */
const imageRef = (value: unknown): { readonly uri: string; readonly cid: string } | undefined =>
  isObject(value) && isObject(value.image) && typeof value.image.uri === "string" && typeof value.image.cid === "string"
    ? { uri: value.image.uri, cid: value.image.cid }
    : undefined;
const refUri = (value: unknown) => imageRef(value)?.uri;

/** The record and version each image use in `value` names, at any depth. */
export function namedImages(value: unknown): readonly { readonly uri: string; readonly cid: string }[] {
  const ref = imageRef(value);
  if (ref !== undefined) return [ref];
  if (Array.isArray(value)) return value.flatMap(namedImages);
  return isObject(value) ? Object.values(value).flatMap(namedImages) : [];
}

/** Every image URI an image use in `value` names, at any depth. */
export const imageUris = (value: unknown): Set<string> => new Set(namedImages(value).map((image) => image.uri));

/** `value` with every image use whose URI `moved` maps naming that record instead. */
export function withImages(
  value: unknown,
  moved: ReadonlyMap<string, { readonly uri: string; readonly cid: string }>,
): unknown {
  const uri = refUri(value);
  if (uri !== undefined) {
    const to = moved.get(uri);
    return to === undefined ? value : { ...(value as Json), image: { uri: to.uri, cid: to.cid } };
  }
  if (Array.isArray(value)) return value.map((item) => withImages(item, moved));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withImages(item, moved)]));
}

/** The most bytes a markdown document's text may have (sh.unset.md.defs#document `text.maxLength`). */
const MAX_TEXT_BYTES = 80_000;

/** What follows a picture's description: its destination, then a title or nothing. */
const DESTINATION = /\]\(\s*<?([^\s<>()]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** `text` without the pictures whose address is in `uris`. Reads the text once, however many brackets it has. */
function withoutPictures(text: string, uris: ReadonlySet<string>): string {
  const kept: string[] = [];
  let from = 0;
  for (const match of text.matchAll(DESTINATION)) {
    if (!uris.has(match[1] as string) || match.index < from) continue;
    // A description holds no `]`, so it starts after the last one.
    const after = Math.max(from, text.lastIndexOf("]", match.index - 1) + 1);
    const start = text.slice(after, match.index).indexOf("![");
    if (start < 0) continue;
    kept.push(text.slice(from, after + start));
    from = match.index + match[0].length;
  }
  return kept.join("") + text.slice(from);
}

/**
 * `value` without any use of `uris`: an array loses the item, an object the field, a markdown document the pictures in
 * its text. Undefined when the text still names one in a form not removed here, or is longer than a document may be.
 */
export function withoutImages(value: unknown, uris: ReadonlySet<string>): unknown {
  const named = (item: unknown) => uris.has(refUri(item) ?? "");
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      if (named(item)) continue;
      const next = withoutImages(item, uris);
      if (next === undefined) return undefined;
      kept.push(next);
    }
    return kept;
  }
  if (!isObject(value) || refUri(value) !== undefined) return value;
  const kept: Json = {};
  for (const [key, item] of Object.entries(value)) {
    if (named(item)) continue;
    const next = withoutImages(item, uris);
    if (next === undefined) return undefined;
    kept[key] = next;
  }
  if (value.$type === "sh.unset.md.defs#document" && typeof value.text === "string") {
    if (Buffer.byteLength(value.text) > MAX_TEXT_BYTES) return undefined;
    const text = withoutPictures(value.text, uris);
    if (markdownImageDestinations(text).some((destination) => uris.has(destination))) return undefined;
    kept.text = text;
  }
  return kept;
}

/** Library records nobody else is shown in a card, by URI, up to their end or, undefined, in any card. */
export type GonePictures = ReadonlyMap<string, PictureEnd | undefined>;

/** The records of the pictures the member deleted, by the changes on record; of two ends the later one counts. */
export function gonePictures(did: Did, narrowings: readonly Narrowing[]): GonePictures {
  const gone = new Map<string, PictureEnd | undefined>();
  for (const [key, end] of narrowings.flatMap((row) => [...pictureKeys(row)])) {
    const uri = imageUri(did, key);
    const known = gone.get(uri);
    if (!gone.has(uri) || end === undefined || (known !== undefined && known.rev < end.rev)) gone.set(uri, end);
  }
  return gone;
}

/**
 * Card `value`, of the public repo's revision `rev` when the index knows it, as someone else may see it while `gone` are
 * being deleted, and once they are. Undefined when its text names one in a form not removed here.
 */
export function withoutGone(value: unknown, gone: GonePictures, rev?: string): unknown {
  if (!isObject(value)) return value;
  const named = namedImages(value.content);
  const means = (uri: string, end: PictureEnd | undefined): boolean => {
    if (end === undefined) return true;
    if (rev === undefined || rev > end.rev) return false;
    const uses = named.filter((use) => use.uri === uri);
    return end.now === undefined || uses.length === 0 || uses.some((use) => use.cid !== end.now);
  };
  const uris = new Set([...gone].flatMap(([uri, end]) => (means(uri, end) ? [uri] : [])));
  if (uris.size === 0) return value;
  const content = withoutImages(value.content, uris);
  return content === undefined ? undefined : { ...value, content };
}

/** `read` with every card `withoutGone`; one that cannot be shown so is left out as a whole. */
export function withoutPicturesIn(
  gone: GonePictures | undefined,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): typeof read {
  if (gone === undefined || gone.size === 0) return read;
  return async (collection, rkey) => {
    const found = await read(collection, rkey);
    if (!found.ok || collection !== CARD_COLLECTION) return found;
    const value = withoutGone(found.value, gone, found.rev);
    return value === undefined ? { ok: false, reason: "not_found" } : { ...found, value };
  };
}

const kindOf = (card: unknown) => {
  const type = isObject(card) && isObject(card.content) ? card.content.$type : undefined;
  return typeof type === "string" ? (type.split(/[.#]/).at(type.endsWith("#document") ? -2 : -1) ?? "") : "";
};

type Read = { readonly images: readonly ListedRecord[]; readonly cards: readonly ListedRecord[] };
type Failed = { readonly ok: false; readonly failure: StoreFailure };

async function read(repo: CardRepo, did: Did): Promise<{ readonly ok: true; readonly read: Read } | Failed> {
  const images = await repo.listRecords(did, IMAGE_COLLECTION);
  if (!images.ok) return images;
  const cards = await repo.listRecords(did, CARD_COLLECTION);
  if (!cards.ok) return cards;
  return { ok: true, read: { images: images.records, cards: cards.records } };
}

/** Both stores read; a space the grant does not reach counts as empty, as GET /me/page/documents has it. */
async function readBoth(stores: Stores, did: Did): Promise<{ readonly ok: true; reads: Map<Store, Read> } | Failed> {
  const reads = new Map<Store, Read>();
  for (const store of ["private", "public"] as const) {
    const result = await read(stores[store], did);
    if (!result.ok && store === "private" && result.failure === "scope_missing") continue;
    if (!result.ok) return result;
    reads.set(store, result.read);
  }
  return { ok: true, reads };
}

export const imageUri = (did: Did, rkey: string) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`;

/** The record's file and pixel size, or undefined for a record that breaks the lexicon. */
export function fileOf(record: ListedRecord) {
  const parsed = parseImageRecord(record.value);
  if (!parsed.ok) return undefined;
  const { aspectRatio, createdAt, image } = parsed.record;
  return { file: blobCid(image), width: aspectRatio.width, height: aspectRatio.height, createdAt };
}

/** Every valid picture in both stores, newest first, with its records and the cards in either store that use them. */
export async function listPictures(
  stores: Stores,
  did: Did,
): Promise<{ readonly ok: true; readonly pictures: readonly Picture[] } | Failed> {
  const both = await readBoth(stores, did);
  if (!both.ok) return both;
  const uses = new Map<string, PictureUse[]>();
  for (const [store, { cards }] of both.reads) {
    for (const card of cards) {
      const content = isObject(card.value) ? card.value.content : undefined;
      for (const uri of imageUris(content)) {
        const use = { store, card: card.rkey, kind: kindOf(card.value) };
        const known = uses.get(uri);
        if (known === undefined) uses.set(uri, [use]);
        else known.push(use);
      }
    }
  }
  const pictures = new Map<
    string,
    { -readonly [K in keyof Picture]: Picture[K] } & { records: PictureRecord[]; uses: PictureUse[] }
  >();
  for (const [store, { images }] of both.reads) {
    for (const image of images) {
      const file = fileOf(image);
      if (file === undefined) continue;
      const picture = pictures.get(file.file) ?? { ...file, records: [], uses: [] };
      picture.records.push({ store, rkey: image.rkey, cid: image.cid });
      for (const use of uses.get(imageUri(did, image.rkey)) ?? []) picture.uses.push(use);
      if (file.createdAt < picture.createdAt) picture.createdAt = file.createdAt;
      pictures.set(file.file, picture);
    }
  }
  return { ok: true, pictures: [...pictures.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

/**
 * A picture seen in neither store. `rev`: the public repo's revision from before that, so every card that means the
 * picture is from then or earlier. `others`: the keys in use for other pictures, each with its record's CID.
 */
export type PictureGone = { readonly rev: string; readonly others: ReadonlyMap<string, string> };

/** The public repo's revision now; without one nothing can be called gone, so it is asked for again later. */
async function publicRev(stores: Stores, did: Did): Promise<{ readonly ok: true; readonly rev: string } | Failed> {
  const head = await stores.public.latestCommit(did);
  if (!head.ok) return head;
  return head.rev === undefined ? { ok: false, failure: "pds_unreachable" } : { ok: true, rev: head.rev };
}

/** A key in both stores counts as the public one, which is what the index has. */
const keysOfOthers = (reads: ReadonlyMap<Store, Read>, file: string): ReadonlyMap<string, string> =>
  new Map(
    (["private", "public"] as const).flatMap((store) =>
      (reads.get(store)?.images ?? [])
        .filter((image) => fileOf(image)?.file !== file)
        .map((image) => [image.rkey, image.cid] as const),
    ),
  );

/** Whether picture `file` is in neither store; undefined while a store still has it. */
export async function pictureGone(
  stores: Stores,
  did: Did,
  file: string,
): Promise<{ readonly ok: true; readonly gone: PictureGone | undefined } | Failed> {
  const before = await publicRev(stores, did);
  if (!before.ok) return before;
  const both = await readBoth(stores, did);
  if (!both.ok) return both;
  const there = [...both.reads.values()].some(({ images }) => images.some((image) => fileOf(image)?.file === file));
  return { ok: true, gone: there ? undefined : { rev: before.rev, others: keysOfOthers(both.reads, file) } };
}

export type DeleteRefusal = "not_found" | "card_kept" | "conflict" | "unconfirmed";

/**
 * Removes picture `file` (blob CID) from every card that uses it, then deletes its records. One commit per store,
 * swapped on the head read first: a change in between is a `conflict` and that store
 * is not written. shortcut: if the second store's commit fails after the first landed, the picture stays listed in
 * the second; deleting again finishes it. Upgrade when a space commit can join a repo commit. `note` is told the keys of
 * the picture's records before anything is written, and stops the deletion with false. `gone`: when it is in neither
 * store any more.
 */
export async function deletePicture(
  stores: Stores,
  did: Did,
  file: string,
  note: (keys: readonly string[]) => Promise<boolean> = () => Promise.resolve(true),
): Promise<
  | { readonly ok: true; readonly gone: PictureGone }
  | Failed
  | { readonly ok: false; readonly code: "not_found"; readonly gone: PictureGone }
  | { readonly ok: false; readonly code: Exclude<DeleteRefusal, "not_found">; readonly card?: string }
> {
  // Before the records: one written after it is then later than it.
  const before = await publicRev(stores, did);
  if (!before.ok) return before;
  const both = await readBoth(stores, did);
  if (!both.ok) return both;
  const others = keysOfOthers(both.reads, file);
  const named = new Set(
    [...both.reads].flatMap(([, { images }]) =>
      images.filter((image) => fileOf(image)?.file === file).map((image) => imageUri(did, image.rkey)),
    ),
  );
  if (named.size === 0) return { ok: false, code: "not_found", gone: { rev: before.rev, others } };
  if (!(await note([...named].map((uri) => uri.slice(imageUri(did, "").length)))))
    return { ok: false, code: "conflict" };
  let { rev } = before;
  const plans: { store: Store; head: string; writes: DocumentWrite[] }[] = [];
  for (const store of both.reads.keys()) {
    const repo = stores[store];
    const head = await repo.latestCommit(did);
    if (!head.ok) return head;
    if (store === "public") rev = head.rev ?? rev;
    // Read again after the head, so the swap protects exactly what the writes are built from.
    const result = await read(repo, did);
    if (!result.ok) return result;
    const writes: DocumentWrite[] = [];
    for (const card of result.read.cards) {
      if (!isObject(card.value)) continue;
      if (imageUris(card.value.content).isDisjointFrom(named)) continue;
      const content = withoutImages(card.value.content, named);
      if (content === undefined) return { ok: false, code: "card_kept", card: card.rkey };
      writes.push({ op: "update", collection: CARD_COLLECTION, rkey: card.rkey, record: { ...card.value, content } });
    }
    for (const image of result.read.images) {
      if (fileOf(image)?.file === file) writes.push({ op: "delete", collection: IMAGE_COLLECTION, rkey: image.rkey });
    }
    plans.push({ store, head: head.cid, writes });
  }
  for (const plan of plans) {
    if (plan.writes.length === 0) continue;
    const applied = await stores[plan.store].applyWrites(did, plan.writes, plan.head);
    if (!applied.ok) {
      const { failure } = applied;
      return failure === "conflict" || failure === "unconfirmed"
        ? { ok: false, code: failure }
        : { ok: false, failure };
    }
  }
  return { ok: true, gone: { rev, others } };
}

export type AddRefusal = "image_draft_missing" | "record_invalid" | "conflict" | "unconfirmed";

/**
 * Picture draft `id` kept in `repo` (the personal space, so a new picture is private until a card uses it) as one
 * library image record; the same file already there is answered as it is.
 */
export async function addPicture(
  repo: CardRepo,
  drafts: DraftPictures,
  did: Did,
  id: string,
  now: string,
): Promise<
  | { readonly ok: true; readonly record: Omit<PictureRecord, "store"> }
  | { readonly ok: false; readonly failure: StoreFailure | "unavailable" }
  | { readonly ok: false; readonly code: AddRefusal }
> {
  const draft = await drafts.draft(did, id);
  if (draft === "unavailable") return { ok: false, failure: "unavailable" };
  if (draft === undefined) return { ok: false, code: "image_draft_missing" };
  const uploaded = await repo.uploadPicture(did, draft.webp);
  // A member's own store has no picture limit of its own; the PDS's refusals are failures.
  if (!uploaded.ok) return "code" in uploaded ? { ok: false, failure: "failed" } : uploaded;
  const head = await repo.latestCommit(did);
  if (!head.ok) return head;
  const images = await repo.listRecords(did, IMAGE_COLLECTION);
  if (!images.ok) return images;
  const same = images.records.find((image) => fileOf(image)?.file === uploaded.file.ref.$link);
  if (same !== undefined) return { ok: true, record: { rkey: same.rkey, cid: same.cid } };
  const record = newImageRecord(uploaded.file, draft, now);
  if (record === undefined) return { ok: false, code: "record_invalid" };
  const rkey = repo.allocateRkey();
  const written = await repo.applyWrites(did, [{ op: "create", collection: IMAGE_COLLECTION, rkey, record }], head.cid);
  if (!written.ok) {
    const { failure } = written;
    return failure === "conflict" || failure === "unconfirmed" ? { ok: false, code: failure } : { ok: false, failure };
  }
  const cid = written.records[0]?.cid;
  return cid === undefined ? { ok: false, code: "unconfirmed" } : { ok: true, record: { rkey, cid } };
}
