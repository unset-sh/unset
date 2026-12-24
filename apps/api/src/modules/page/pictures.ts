// The member's pictures page: every library image in their repo and personal space, read from the PDS each time, with
// the cards that use it. A picture is one file (blob CID) that may have a record in each store. Details in
// docs/domains.md.
import { blobCid } from "@unset-sh/lexicons";
import { newImageRecord, parseImageRecord } from "../../shared/records/image.ts";
import { PROFILE_COLLECTION } from "../../shared/records/profile.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { CardRepo, ListedRecord } from "../../shared/documents/card-repo.ts";
import type { DraftPictures } from "../../shared/documents/own-documents.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { imageUri, namedImages, withoutImages } from "../../shared/documents/card-pictures.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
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
  /** Only the space has it: every public record that could name its file was read, and none does. */
  readonly private?: true;
};

/** A picture as a card means it: the record's address and version, as another one may have that address in the other store. */
const versionOf = ({ uri, cid }: { readonly uri: string; readonly cid: string }) => `${uri} ${cid}`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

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

/** The record's file and pixel size, or undefined for a record that breaks the lexicon. */
export function fileOf(record: ListedRecord) {
  const parsed = parseImageRecord(record.value);
  if (!parsed.ok) return undefined;
  const { aspectRatio, createdAt, image } = parsed.record;
  return { file: blobCid(image), width: aspectRatio.width, height: aspectRatio.height, createdAt };
}

/**
 * Every file the member's public pictures, cards and profile name, in whatever field and also where a record breaks the
 * lexicon: their server gives each to anyone. Undefined while the profile cannot be read.
 */
async function publicFiles(
  repo: CardRepo,
  did: Did,
  { images, cards }: Read,
): Promise<ReadonlySet<string> | undefined> {
  const profile = await repo.listRecords(did, PROFILE_COLLECTION);
  if (!profile.ok) return undefined;
  // A file is named by its CID alone, in both forms of a blob (https://atproto.com/specs/data-model, "blob").
  const named = [...images, ...cards, ...profile.records].flatMap(({ value }) =>
    [...(JSON.stringify(value) ?? "").matchAll(/"(b[a-z2-7]{58})"/g)].map(([, cid]) => cid ?? ""),
  );
  return new Set(named);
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
      for (const version of new Set(namedImages(content).map(versionOf))) {
        const use = { store, card: card.rkey, kind: kindOf(card.value) };
        const known = uses.get(version);
        if (known === undefined) uses.set(version, [use]);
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
      // Its records in the two stores can be the same one, and then the same cards name both.
      for (const use of uses.get(versionOf({ uri: imageUri(did, image.rkey), cid: image.cid })) ?? [])
        if (!picture.uses.includes(use)) picture.uses.push(use);
      if (file.createdAt < picture.createdAt) picture.createdAt = file.createdAt;
      pictures.set(file.file, picture);
    }
  }
  const open = both.reads.get("public");
  const named = open === undefined ? undefined : await publicFiles(stores.public, did, open);
  const listed = [...pictures.values()].map((picture) =>
    named === undefined || named.has(picture.file) ? picture : { ...picture, private: true as const },
  );
  return { ok: true, pictures: listed.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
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
 * the picture's records, each with its versions, before anything is written, and stops the deletion with false. `gone`: when it is in neither
 * store any more.
 */
export async function deletePicture(
  stores: Stores,
  did: Did,
  file: string,
  note: (keys: ReadonlyMap<string, readonly string[]>) => Promise<boolean> = () => Promise.resolve(true),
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
  const going = [...both.reads].flatMap(([, { images }]) =>
    images
      .filter((image) => fileOf(image)?.file === file)
      .map((image) => ({ uri: imageUri(did, image.rkey), cid: image.cid })),
  );
  const named = new Set(going.map(({ uri }) => uri));
  const versions = new Set(going.map(versionOf));
  const means = (use: (typeof going)[number]) => versions.has(versionOf(use));
  if (named.size === 0) return { ok: false, code: "not_found", gone: { rev: before.rev, others } };
  const keys = Map.groupBy(going, ({ uri }) => uri.slice(imageUri(did, "").length));
  if (!(await note(new Map([...keys].map(([key, uses]) => [key, [...new Set(uses.map(({ cid }) => cid))]])))))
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
      if (!namedImages(card.value.content).some(means)) continue;
      const content = withoutImages(card.value.content, named, means);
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
  if (same !== undefined) {
    await draft.saved();
    return { ok: true, record: { rkey: same.rkey, cid: same.cid } };
  }
  const record = newImageRecord(uploaded.file, draft, now);
  if (record === undefined) return { ok: false, code: "record_invalid" };
  const rkey = repo.allocateRkey();
  const written = await repo.applyWrites(did, [{ op: "create", collection: IMAGE_COLLECTION, rkey, record }], head.cid);
  if (!written.ok) {
    const { failure } = written;
    return failure === "conflict" || failure === "unconfirmed" ? { ok: false, code: failure } : { ok: false, failure };
  }
  await draft.saved();
  const cid = written.records[0]?.cid;
  return cid === undefined ? { ok: false, code: "unconfirmed" } : { ok: true, record: { rkey, cid } };
}
