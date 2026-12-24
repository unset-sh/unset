// The cards an unsigned visitor sees on an account's main page. Name and description stay public whatever the page's
// visibility; GET /users/:actor/profile (modules/profile) decides per caller whether they see the cards at all.
import { CARD_TYPES } from "@unset-sh/card-grid";
import { arrangeAlone } from "@unset-sh/card-grid/arrange";
import { fromJson, sh } from "@unset-sh/lexicons";
import type { ImageUse } from "../records/document.ts";
import type { Did } from "../identity/index.ts";
import { type CardBody, cardBody } from "../records/card-kinds.ts";
import { readLeniently } from "../records/lenient-record.ts";
import { PROFILE_COLLECTION } from "../records/profile.ts";
import {
  cardVisibility,
  MAIN_PAGE,
  namesLevel,
  PAGE_COLLECTION,
  readVisibility,
  type Visibility,
} from "./visibility.ts";

const card = sh.unset.card;
const page = sh.unset.actor.page;

export const CARD_COLLECTION = card.$nsid;
export const DOCUMENT_TYPE = "sh.unset.md.defs#document";

/**
 * A card's cell on the page grid (sh.unset.actor.page#gridPlace); clamping, overlaps and unplaced cards are the
 * reader's to lay out.
 */
export type CardLayout = Readonly<Omit<sh.unset.actor.page.GridPlace, "$type">>;

/** One card as a reader shows it, with its cell on the page when it has one. */
export type PublicCard = CardBody & {
  readonly layout?: CardLayout;
  /** Internal identity for merging the same card from several audience spaces; never sent by the profile API. */
  readonly sourceUri?: string;
  /** Where its level's readers are given it: its at:space address (modules/profile/visible-cards.ts). */
  readonly address?: string;
};

/**
 * The public response shape, without the internal merge identity. What a reader can bookmark a card by: its record key
 * for one in `public`, the \`address\` it came with for one shared with an audience.
 */
export function presentCards(cards: readonly PublicCard[], public_: readonly PublicCard[] = []) {
  const open = new Set(public_.flatMap((card) => (card.sourceUri === undefined ? [] : [card.sourceUri])));
  return cards.map(({ sourceUri, address, ...card }) =>
    sourceUri !== undefined && open.has(sourceUri)
      ? { ...card, rkey: sourceUri.slice(sourceUri.lastIndexOf("/") + 1) }
      : { ...card, ...(address === undefined ? {} : { address }) },
  );
}

/**
 * `cards` as a reader other than the owner gets them: at the places web draws these cards in on their own. The stored
 * places are those of the owner's whole page, and their gaps would tell of cards the reader is not shown.
 */
export function placedAlone(cards: readonly PublicCard[]): readonly PublicCard[] {
  // With no place stored there is none to tell anything, and web works them out.
  if (cards.every((card) => card.layout === undefined)) return cards;
  return arrangeAlone(
    cards,
    (card) => card.layout ?? null,
    (card) => CARD_TYPES[card.kind],
  ).map(({ item, place }) => ({ ...item, layout: place }));
}

/** Identity for deduplication: equal content in two different cards is still two cards; the first source wins. */
export function uniqueCards(cards: readonly PublicCard[]): PublicCard[] {
  const seen = new Set<string>();
  return cards.filter((card) => {
    if (card.sourceUri === undefined) return true;
    if (seen.has(card.sourceUri)) return false;
    seen.add(card.sourceUri);
    return true;
  });
}
/**
 * What is known here of an account's public repo: the latest revision of it, and the one the index has reached, which has
 * everything up to there. Null for an index that has nothing of it.
 */
export type RepoKnown = { readonly newest: string; readonly reached: string | null };
/** How long the index has had a version without a break, null when that is not known, and whether Tap saw it written then. */
export type Had = { readonly since: string | null; readonly live: boolean };

export type PublicRecordRead =
  | {
      readonly ok: true;
      readonly value: unknown;
      /** Which version it is and where it was found, for `isCurrent` (narrowing.ts). */
      readonly cid?: string | undefined;
      readonly indexed?: Had & { readonly rev: string };
      readonly head?: string | undefined;
      readonly known?: RepoKnown | undefined;
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };

export type CardRef = {
  readonly uri: string;
  readonly rkey: string;
  readonly layout?: CardLayout;
  /** The card's own level as the entry names it (sh.unset.actor.page#cardRef), unread; visibility.ts judges it. */
  readonly visibility?: string;
};

/** at://<did>/sh.unset.card/<rkey>, with no query or fragment. Anything else is not this account's card. */
export function cardRef(did: string, uri: string): CardRef | undefined {
  if (!uri.startsWith("at://") || /[?#]/.test(uri)) return undefined;
  const [authority, collection, rkey, ...rest] = uri.slice("at://".length).split("/");
  if (authority !== did || collection !== CARD_COLLECTION || !rkey || rest.length !== 0) return undefined;
  return { uri, rkey };
}

/** The record key of this account's card that `entry`, a page's entry of any shape, names; undefined when it names none. */
export function cardKey(did: string, entry: unknown): string | undefined {
  const uri = typeof entry === "object" && entry !== null ? (entry as { uri?: unknown }).uri : undefined;
  return typeof uri === "string" ? cardRef(did, uri)?.rkey : undefined;
}

/**
 * The stored page as the lexicon reads it, each broken field read as absent: a broken entry drops its card, a broken
 * visibility reads as owner-only. Undefined when the page cannot be read.
 */
export function parsedPage(stored: unknown) {
  return readLeniently(page, PAGE_COLLECTION, stored, (path) =>
    path.at(-1) === "visibility" ? "owner-only" : undefined,
  );
}

/** The most entries a page lists (sh.unset.actor.page `cards.maxLength`). */
export const PAGE_CARDS = 100;

/**
 * Whether a page of `count` entries, `changed` of them written by this edit, fits the lexicon; only the edited entries
 * are judged.
 */
export function entriesFit(count: number, changed: readonly unknown[]): boolean {
  if (count > PAGE_CARDS) return false;
  try {
    return page.$safeParse(fromJson({ $type: PAGE_COLLECTION, cards: [...changed] })).success;
  } catch {
    return false;
  }
}

/** Whether the stored page holds exactly what the lexicon says, for a step that must know every card it names. */
export function pageIntact(stored: unknown): boolean {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return false;
  try {
    return page.$safeParse(fromJson({ ...stored, $type: PAGE_COLLECTION })).success;
  } catch {
    return false;
  }
}

/** Card addresses on the main page, in order, each once with its first entry's layout, whatever its visibility. */
export function cardRefs(did: string, stored: unknown): readonly CardRef[] {
  const record = parsedPage(stored);
  if (record?.cards === undefined) return [];
  const seen = new Set<string>();
  const refs: CardRef[] = [];
  for (const entry of record.cards) {
    if (seen.has(entry.uri)) continue;
    const ref = cardRef(did, entry.uri);
    if (ref === undefined) continue;
    seen.add(entry.uri);
    const level = entry.visibility === undefined ? {} : { visibility: entry.visibility };
    if (entry.layout === undefined) {
      refs.push({ ...ref, ...level });
      continue;
    }
    const { x, y, w, h } = entry.layout;
    refs.push({ ...ref, layout: { x, y, w, h }, ...level });
  }
  return refs;
}

/** The stored card as the lexicon reads it, each broken field read as absent; undefined when its content is lost. */
export function parsedCard(stored: unknown) {
  return readLeniently(card, CARD_COLLECTION, stored);
}

/** Every library image a card shows. */
function imagesOf(body: CardBody): readonly ImageUse[] {
  switch (body.kind) {
    case "text":
    case "pictures":
      return body.images ?? [];
    case "projects":
      return body.items.flatMap((item) => (item.image === undefined ? [] : [item.image]));
    case "article":
      return body.cover === undefined ? [] : [body.cover];
    default:
      return [];
  }
}

/**
 * Whether every library image the card shows is in `did`'s own repo; another client can write a card naming anyone's
 * image, and such a card is not shown.
 */
function showsOwnImages(did: string, body: CardBody): boolean {
  const own = `at://${did}/`;
  return imagesOf(body).every((use) => use.image.uri.startsWith(own));
}

/** What a reader shows for one card; undefined for an unknown kind, and for a broken, empty or missing card. */
function publicCard(did: string, ref: CardRef, stored: unknown): PublicCard | undefined {
  const record = parsedCard(stored);
  const body = record === undefined ? undefined : cardBody(record);
  if (body === undefined || !showsOwnImages(did, body)) return undefined;
  return { ...body, sourceUri: ref.uri, ...(ref.layout === undefined ? {} : { layout: ref.layout }) };
}

/**
 * The main page's cards. A page or card the PDS could not return fails the read, so an outage is not shown as missing
 * cards.
 */
/** How many card reads one public page sends to the member's PDS at once. */
const READS_AT_ONCE = 8;

export async function publicPage(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
  /** Which of the page's entries to show; every one when left out. Its cards are not read. */
  keep: (ref: CardRef) => boolean = () => true,
  /** Told every card about to be read, for a `read` that can fetch them together. */
  ahead?: (rkeys: readonly string[]) => Promise<void>,
): Promise<
  | {
      readonly ok: true;
      readonly cards: readonly PublicCard[];
      readonly visibility: Visibility;
      /** The member has saved no page yet. */
      readonly noPage?: true;
      /** The page names no level, so only the cards here are for anyone else (visibility.ts `cardsLevel`). */
      readonly noLevel?: true;
      /** How many cards the page lists that are not there or cannot be made out; absent when none. For its owner only. */
      readonly leftOut?: number;
    }
  | { readonly ok: false; readonly reason: "unavailable" | "failed" }
> {
  const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
  if (!stored.ok) {
    switch (stored.reason) {
      case "not_found":
        return { ok: true, cards: [], visibility: "public", noPage: true };
      case "unavailable":
        return { ok: false, reason: "unavailable" };
      case "failed":
        return { ok: false, reason: "failed" };
      default:
        return stored.reason satisfies never;
    }
  }
  const refs = cardRefs(did, stored.value).filter(keep);
  if (refs.length > 0) await ahead?.(refs.map((ref) => ref.rkey));
  const cards: PublicCard[] = [];
  let leftOut = 0;
  // A full page is up to 100 reads: too slow in sequence, too many at once, so they go in groups of READS_AT_ONCE. A
  // stored record can be 1 MiB of anything, so only the card read from it is kept.
  for (let start = 0; start < refs.length; start += READS_AT_ONCE) {
    const group = refs.slice(start, start + READS_AT_ONCE);
    const records = await Promise.all(group.map((ref) => read(CARD_COLLECTION, ref.rkey)));
    for (const [index, ref] of group.entries()) {
      const record = records[index] as PublicRecordRead;
      if (!record.ok) {
        switch (record.reason) {
          case "not_found":
            leftOut += 1;
            continue;
          case "unavailable":
            return { ok: false, reason: "unavailable" };
          case "failed":
            return { ok: false, reason: "failed" };
          default:
            return record.reason satisfies never;
        }
      }
      const card = publicCard(did, ref, record.value);
      if (card === undefined) leftOut += 1;
      else cards.push(card);
    }
  }
  return {
    ok: true,
    cards,
    visibility: readVisibility(stored.value),
    ...(namesLevel(stored.value) ? {} : { noLevel: true }),
    ...(leftOut === 0 ? {} : { leftOut }),
  };
}

/**
 * A member's public profile record (`{}` without a saved name or bio) and their page's cards; an account with neither
 * record is not_found.
 */
export async function publicMember(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
  keep?: (ref: CardRef) => boolean,
  ahead?: (rkeys: readonly string[]) => Promise<void>,
): Promise<
  | {
      readonly ok: true;
      readonly profile: unknown;
      /** How the index has the profile, null when it was read elsewhere. */
      readonly profileHad: Had | null;
      readonly cards: readonly PublicCard[];
      /** Who the member lets see their page (visibility.ts `readVisibility`). */
      readonly visibility: Visibility;
      /** The member has saved no page yet. */
      readonly noPage?: true;
      /** As in `publicPage`. */
      readonly noLevel?: true;
      readonly leftOut?: number;
    }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
> {
  const profile = await read(PROFILE_COLLECTION, MAIN_PAGE);
  if (!profile.ok && profile.reason !== "not_found") return profile;
  if (!profile.ok) {
    const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
    if (!stored.ok) return stored;
  }
  const page = await publicPage(did, read, keep, ahead);
  return page.ok
    ? {
        ok: true,
        profile: profile.ok ? profile.value : {},
        profileHad: (profile.ok ? profile.indexed : undefined) ?? null,
        cards: page.cards,
        visibility: page.visibility,
        ...(page.noPage ? { noPage: true } : {}),
        ...(page.noLevel ? { noLevel: true } : {}),
        ...(page.leftOut === undefined ? {} : { leftOut: page.leftOut }),
      }
    : page;
}

const IMAGE_COLLECTION = "sh.unset.embed.image";

/** Whether a public page's entry is for everyone: one marked for fewer people is not, though the public repo holds it. */
export const forEveryone = (ref: CardRef): boolean => cardVisibility("public", ref.visibility) === "public";

/** Whether any of `cards` shows `owner`'s library image `rkey` at version `cid`, in any field that names an image. */
export function showsImage(cards: readonly PublicCard[], owner: Did, rkey: string, cid: string): boolean {
  const uri = `at://${owner}/${IMAGE_COLLECTION}/${rkey}`;
  const names = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(names);
    if (typeof value !== "object" || value === null) return false;
    const image = (value as { image?: unknown }).image;
    if (typeof image === "object" && image !== null) {
      const ref = image as { uri?: unknown; cid?: unknown };
      if (ref.uri === uri && ref.cid === cid) return true;
    }
    return Object.values(value).some(names);
  };
  return cards.some(names);
}
