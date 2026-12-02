// The member's pictures page: every library image in their two stores (the public repo and the personal space), read
// from the PDS each time, with the cards that use it. Deleting one removes it from every card first, then deletes its
// record; the lexicon already says a reader shows nothing for a reference to a deleted image, so this only keeps the
// cards tidy. A markdown card loses the picture's `![…](at://…)` from its text too; a text that still names the picture
// some other way is refused rather than left pointing at nothing.
import { markdownImageDestinations } from "../image/document.ts";
import { parseImageRecord } from "../image/image.ts";
import type { Did } from "../identity/index.ts";
import type { CardRepo, ListedRecord } from "./card-repo.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "./page-commit.ts";
import { CARD_COLLECTION } from "./public-page.ts";
import type { StoreFailure } from "./store.ts";

export type Store = "public" | "private";
export type Stores = Readonly<Record<Store, CardRepo>>;

/** A card that shows the picture: its store, record key and kind (the last part of its content's $type). */
export type PictureUse = { readonly store: Store; readonly card: string; readonly kind: string };

export type Picture = {
  readonly store: Store;
  readonly rkey: string;
  readonly cid: string;
  readonly width: number;
  readonly height: number;
  readonly createdAt: string;
  readonly uses: readonly PictureUse[];
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

/** An sh.unset.embed.defs#imageRef: an object whose `image` is a strong ref. */
const refUri = (value: unknown): string | undefined =>
  isObject(value) && isObject(value.image) && typeof value.image.uri === "string" && typeof value.image.cid === "string"
    ? value.image.uri
    : undefined;

/** Every image URI an image use in `value` names, at any depth. */
export function imageUris(value: unknown, found = new Set<string>()): Set<string> {
  const uri = refUri(value);
  if (uri !== undefined) found.add(uri);
  else if (Array.isArray(value)) for (const item of value) imageUris(item, found);
  else if (isObject(value)) for (const item of Object.values(value)) imageUris(item, found);
  return found;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `value` without any use of `uri`: an array loses the item, an object the field, and a markdown document the
 * pictures in its text. Undefined when the text still names the picture in a form not removed here.
 */
export function withoutImage(value: unknown, uri: string): unknown {
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      if (refUri(item) === uri) continue;
      const next = withoutImage(item, uri);
      if (next === undefined) return undefined;
      kept.push(next);
    }
    return kept;
  }
  if (!isObject(value) || refUri(value) !== undefined) return value;
  const kept: Json = {};
  for (const [key, item] of Object.entries(value)) {
    if (refUri(item) === uri) continue;
    const next = withoutImage(item, uri);
    if (next === undefined) return undefined;
    kept[key] = next;
  }
  if (value.$type === "sh.unset.md.defs#document" && typeof value.text === "string") {
    const picture = new RegExp(`!\\[[^\\]]*\\]\\(\\s*<?${escaped(uri)}>?(?:\\s+"[^"]*")?\\s*\\)`, "g");
    kept.text = value.text.replace(picture, "");
    if (markdownImageDestinations(kept.text as string).includes(uri)) return undefined;
  }
  return kept;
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

const imageUri = (did: Did, rkey: string) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`;

/**
 * Every valid library image in both stores, newest first, with the cards in either store that use it. A space the grant
 * does not reach counts as empty.
 */
export async function listPictures(
  stores: Stores,
  did: Did,
): Promise<{ readonly ok: true; readonly pictures: readonly Picture[] } | Failed> {
  const reads = new Map<Store, Read>();
  for (const store of ["public", "private"] as const) {
    const result = await read(stores[store], did);
    // A grant without the space permission could never have made a private picture (as GET /me/page/documents).
    if (!result.ok && store === "private" && result.failure === "scope_missing") continue;
    if (!result.ok) return result;
    reads.set(store, result.read);
  }
  const uses = new Map<string, PictureUse[]>();
  for (const [store, { cards }] of reads) {
    for (const card of cards) {
      const content = isObject(card.value) ? card.value.content : undefined;
      for (const uri of imageUris(content)) {
        uses.set(uri, [...(uses.get(uri) ?? []), { store, card: card.rkey, kind: kindOf(card.value) }]);
      }
    }
  }
  const pictures: Picture[] = [];
  for (const [store, { images }] of reads) {
    for (const image of images) {
      const parsed = parseImageRecord(image.value);
      if (!parsed.ok) continue;
      const { aspectRatio, createdAt } = parsed.record;
      pictures.push({
        store,
        rkey: image.rkey,
        cid: image.cid,
        width: aspectRatio.width,
        height: aspectRatio.height,
        createdAt,
        uses: uses.get(imageUri(did, image.rkey)) ?? [],
      });
    }
  }
  pictures.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { ok: true, pictures };
}

export type DeleteRefusal = "not_found" | "card_kept" | "conflict" | "unconfirmed";

/**
 * Removes picture `rkey` of `store` from every card that uses it, then deletes its record. One commit per store, the
 * other store's first, each swapped on the head read before its cards: a change in between is a `conflict` and that
 * store is not written. shortcut: if the owning store's commit fails after the other's landed, those cards have lost
 * the picture while it stays listed; deleting again finishes it. Upgrade when a space commit can join a repo commit.
 */
export async function deletePicture(
  stores: Stores,
  did: Did,
  store: Store,
  rkey: string,
): Promise<
  { readonly ok: true } | Failed | { readonly ok: false; readonly code: DeleteRefusal; readonly card?: string }
> {
  const uri = imageUri(did, rkey);
  const order: readonly Store[] = store === "public" ? ["private", "public"] : ["public", "private"];
  const plans: { store: Store; head: string; writes: DocumentWrite[] }[] = [];
  for (const each of order) {
    const repo = stores[each];
    const head = await repo.latestCommit(did);
    if (!head.ok) return head;
    const result = await read(repo, did);
    if (!result.ok) return result;
    const writes: DocumentWrite[] = [];
    for (const card of result.read.cards) {
      if (!isObject(card.value) || !imageUris(card.value.content).has(uri)) continue;
      const content = withoutImage(card.value.content, uri);
      if (content === undefined) return { ok: false, code: "card_kept", card: card.rkey };
      writes.push({ op: "update", collection: CARD_COLLECTION, rkey: card.rkey, record: { ...card.value, content } });
    }
    if (each === store) {
      if (!result.read.images.some((image) => image.rkey === rkey)) return { ok: false, code: "not_found" };
      writes.push({ op: "delete", collection: IMAGE_COLLECTION, rkey });
    }
    plans.push({ store: each, head: head.cid, writes });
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
  return { ok: true };
}
