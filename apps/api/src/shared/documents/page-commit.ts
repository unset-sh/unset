// The com.atproto.repo.applyWrites list for one save of the caller's page: each entry a whole record or a delete,
// unchanged records left out. The order rule for page entries is in docs/domains.md.
import { isDeepStrictEqual } from "node:util";
import { sh } from "@unset-sh/lexicons";
import { CARD_COLLECTION, type CardLayout, cardRef, entriesFit, PAGE_CARDS, parsedPage } from "./public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "./visibility.ts";
import type { PROFILE_COLLECTION } from "../records/profile.ts";

export type CardWrite =
  | {
      readonly op: "create" | "update";
      readonly rkey: string;
      readonly record: Readonly<Record<string, unknown>>;
    }
  | { readonly op: "delete"; readonly rkey: string; readonly record?: never };

/** The collections a save writes: cards, the page, and the library images new pictures become. */
export const IMAGE_COLLECTION = sh.unset.embed.image.$nsid;
/** The earlier record of a member's look: a save that puts the look in the page deletes it (style.ts). */
export const EARLIER_LOOK = sh.unset.actor.style.$nsid;
export type DocumentWrite =
  | (CardWrite & {
      readonly collection: typeof CARD_COLLECTION | typeof PAGE_COLLECTION | typeof IMAGE_COLLECTION;
    })
  /** The member's profile as it is, to move the head of a repo without a page (modules/page/card-visibility.ts). */
  | {
      readonly op: "update";
      readonly collection: typeof PROFILE_COLLECTION;
      readonly rkey: string;
      readonly record: Readonly<Record<string, unknown>>;
    }
  | (Extract<CardWrite, { op: "delete" }> & { readonly collection: typeof EARLIER_LOOK });

/**
 * A card the save names, in its order: its layout, null to remove it, or absent to keep the stored one. A card not on
 * the page yet is added.
 */
export type CardPlace = { readonly rkey: string; readonly layout?: CardLayout | null };

/** Why the page cannot list the new cards: it would pass the lexicon's 100, or the stored page is not valid. */
export type PageRefusal = "page_full" | "page_invalid";

/** A card named twice in one commit: its place and its writes would be ambiguous. */
export type CommitRefusal = PageRefusal | "card_repeated";

export type DocumentCommit =
  | { readonly ok: true; readonly writes: readonly DocumentWrite[] }
  | { readonly ok: false; readonly code: CommitRefusal };

/**
 * One commit: card writes in order, then the page when its entries changed. A first page is `createdAt` and the new
 * entries; an existing one keeps visibility and every other field. Writing or placing a card twice is `card_repeated`.
 */
export function documentCommit(input: {
  readonly did: string;
  readonly existingPage: unknown;
  readonly cards: readonly CardWrite[];
  readonly places: readonly CardPlace[];
  readonly now: string;
}): DocumentCommit {
  const writes: DocumentWrite[] = input.cards.map((item) => ({ ...item, collection: CARD_COLLECTION }));
  const deleted = new Set(input.cards.filter((item) => item.op === "delete").map((item) => item.rkey));
  const written = new Set(input.cards.map((item) => item.rkey));
  const placed = new Set(input.places.map((place) => place.rkey));
  if (
    written.size !== input.cards.length ||
    placed.size !== input.places.length ||
    input.places.some((place) => deleted.has(place.rkey))
  )
    return { ok: false, code: "card_repeated" };
  if (deleted.size === 0 && input.places.length === 0) return { ok: true, writes };
  const next = nextPage(input.did, input.existingPage, deleted, input.places, input.now);
  if (!next.ok) return next;
  if (next.record !== undefined)
    writes.push({ op: next.op, collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: next.record });
  return { ok: true, writes };
}

function nextPage(
  did: string,
  existing: unknown,
  deleted: ReadonlySet<string>,
  places: readonly CardPlace[],
  now: string,
):
  | { readonly ok: true; readonly op: "create" | "update"; readonly record?: Record<string, unknown> }
  | { readonly ok: false; readonly code: PageRefusal } {
  if (existing !== null && parsedPage(existing) === undefined) return { ok: false, code: "page_invalid" };
  const { $type: _type, ...kept } = existing === null ? {} : (existing as Record<string, unknown>);
  const stored: readonly unknown[] = Array.isArray(kept.cards) ? kept.cards : [];
  const remaining = stored.filter((entry) => !deleted.has(rkeyOf(did, entry) ?? ""));
  // Each named stored card's place: its first entry, in page order.
  const first = new Map<string, number>();
  remaining.forEach((entry, index) => {
    const rkey = rkeyOf(did, entry);
    if (rkey !== undefined && !first.has(rkey)) first.set(rkey, index);
  });
  const slots = places
    .map((place) => first.get(place.rkey))
    .filter((slot) => slot !== undefined)
    .sort((a, b) => a - b);
  // Entries are read from `remaining`, so a slot filled earlier never hides the card that held it.
  const cards = [...remaining];
  places.forEach((place, order) => {
    const at = first.get(place.rkey);
    const entry =
      at === undefined
        ? placed({ uri: `at://${did}/${CARD_COLLECTION}/${place.rkey}` }, place)
        : placed(remaining[at], place);
    const slot = slots[order];
    if (slot === undefined) cards.push(entry);
    else cards[slot] = entry;
  });
  if (cards.length > PAGE_CARDS) return { ok: false, code: "page_full" };
  const changed = cards.filter((entry) => !stored.includes(entry));
  if (cards.length === stored.length && cards.every((entry, index) => entry === stored[index]))
    return { ok: true, op: "update" };
  const createdAt = typeof kept.createdAt === "string" ? kept.createdAt : now;
  const record = { ...kept, $type: PAGE_COLLECTION, cards, createdAt };
  if (!entriesFit(cards.length, changed)) return { ok: false, code: "page_invalid" };
  return { ok: true, op: existing === null ? "create" : "update", record };
}

function rkeyOf(did: string, entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const uri = (entry as { uri?: unknown }).uri;
  return typeof uri === "string" ? cardRef(did, uri)?.rkey : undefined;
}

/** The entry with the place's layout. The same object when nothing changes, so an unchanged page is not rewritten. */
function placed(entry: unknown, place: CardPlace): unknown {
  if (place.layout === undefined || typeof entry !== "object" || entry === null) return entry;
  const { layout: stored, ...rest } = entry as { layout?: unknown };
  if (place.layout === null) return stored === undefined ? entry : rest;
  if (sameLayout(stored, place.layout)) return entry;
  return { ...rest, layout: { ...place.layout } };
}

/** Whether a stored layout, of any shape, is `layout`. */
export function sameLayout(stored: unknown, layout: CardLayout): boolean {
  if (typeof stored !== "object" || stored === null) return false;
  const { x, y, w, h } = stored as Partial<Record<keyof CardLayout, unknown>>;
  return x === layout.x && y === layout.y && w === layout.w && h === layout.h;
}

/**
 * Whether the page record `next` is `stored` with entries taken out and nothing else: each one left is as it was, in the
 * order it was in, and so is every other field. A page that has no date yet gets one with any change.
 */
export function onlyLosesCards(stored: unknown, next: Readonly<Record<string, unknown>>): boolean {
  if (typeof stored !== "object" || stored === null) return false;
  const { cards: held, ...before } = stored as Record<string, unknown>;
  const { cards: left, ...after } = next;
  if (!Array.isArray(held) || !Array.isArray(left)) return false;
  const dated = typeof before.createdAt === "string" ? before : { ...before, createdAt: after.createdAt };
  if (!isDeepStrictEqual(after, dated)) return false;
  let from = 0;
  return left.every((entry) => {
    const at = held.findIndex((each, index) => index >= from && isDeepStrictEqual(each, entry));
    from = at + 1;
    return at !== -1;
  });
}
