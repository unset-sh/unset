// The cards an unsigned visitor sees on an account's main page, every kind this version knows (card-kinds.ts).
// Name and description stay on the profile record and are not chosen here. The visibility setting does not hide them: it is advisory for now, and
// a signed-out visitor may see the full public profile page. This may change when AT Protocol spaces arrive.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { ImageUse } from "../image/document.ts";
import { type CardBody, cardBody } from "./card-kinds.ts";
import { PROFILE_COLLECTION } from "./profile.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "./visibility.ts";

const card = sh.unset.card;
const page = sh.unset.actor.page;

export const CARD_COLLECTION = card.$nsid;
export const DOCUMENT_TYPE = "sh.unset.md.defs#document";

/**
 * A card's cell on the page's grid (sh.unset.actor.page#gridPlace), as the lexicon validated it. Clamping to the
 * grid's columns, overlaps and a card with no layout are the reader's to lay out.
 */
export type CardLayout = Readonly<Omit<sh.unset.actor.page.GridPlace, "$type">>;

/** One card as a reader shows it, with its cell on the page when it has one. */
export type PublicCard = CardBody & { readonly layout?: CardLayout };
export type PublicRecordRead =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "unavailable" | "failed";
    };

type CardRef = {
  readonly uri: string;
  readonly rkey: string;
  readonly layout?: CardLayout;
};

/** at://<did>/sh.unset.card/<rkey>, with no query or fragment. Anything else is not this account's card. */
export function cardRef(did: string, uri: string): CardRef | undefined {
  if (!uri.startsWith("at://") || /[?#]/.test(uri)) return undefined;
  const [authority, collection, rkey, ...rest] = uri
    .slice("at://".length)
    .split("/");
  if (
    authority !== did ||
    collection !== CARD_COLLECTION ||
    !rkey ||
    rest.length !== 0
  )
    return undefined;
  return { uri, rkey };
}

/** The stored page as the lexicon reads it, or undefined when it breaks the lexicon. */
export function parsedPage(stored: unknown) {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored))
    return undefined;
  try {
    const result = page.$safeParse(
      fromJson({ ...stored, $type: PAGE_COLLECTION }),
    );
    return result.success ? result.value : undefined;
  } catch {
    return undefined;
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
    if (entry.layout === undefined) {
      refs.push(ref);
      continue;
    }
    const { x, y, w, h } = entry.layout;
    refs.push({ ...ref, layout: { x, y, w, h } });
  }
  return refs;
}

/** The stored card as the lexicon reads it, or undefined when it breaks the lexicon. */
export function parsedCard(stored: unknown) {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored))
    return undefined;
  try {
    const result = card.$safeParse(
      fromJson({ ...stored, $type: CARD_COLLECTION }),
    );
    return result.success ? result.value : undefined;
  } catch {
    return undefined;
  }
}

/** Every library image a card shows. */
function imagesOf(body: CardBody): readonly ImageUse[] {
  switch (body.kind) {
    case "text":
    case "pictures":
      return body.images ?? [];
    case "projects":
      return body.items.flatMap((item) =>
        item.image === undefined ? [] : [item.image],
      );
    case "article":
      return body.cover === undefined ? [] : [body.cover];
    default:
      return [];
  }
}

/**
 * Whether every library image the card shows is in `did`'s own repo. Our writes add only the owner's own pictures
 * (save-content.ts `image_new`, drafts publish to the caller's repo), but another client can write a card naming
 * anyone's image; such a card is not shown, so no page passes off another account's picture as its own.
 */
function showsOwnImages(did: string, body: CardBody): boolean {
  const own = `at://${did}/`;
  return imagesOf(body).every((use) => use.image.uri.startsWith(own));
}

/**
 * What a reader shows for the named cards, in that order. A kind this version does not know, a card that breaks the
 * lexicon or has nothing to show, and a missing value are skipped.
 */
function publicCards(
  did: string,
  refs: readonly CardRef[],
  cards: ReadonlyMap<string, unknown>,
): readonly PublicCard[] {
  const shown: PublicCard[] = [];
  for (const ref of refs) {
    const record = parsedCard(cards.get(ref.uri));
    const body = record === undefined ? undefined : cardBody(record);
    if (body === undefined || !showsOwnImages(did, body)) continue;
    shown.push(
      ref.layout === undefined ? body : { ...body, layout: ref.layout },
    );
  }
  return shown;
}

/**
 * The main page's cards. A missing page is
 * empty. A page or card the PDS could not return fails the read, so an outage is not shown as a page with cards
 * missing. A card that is not there is skipped.
 */
/** How many card reads one public page sends to the member's PDS at once. */
const READS_AT_ONCE = 8;

export async function publicPage(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<
  | { readonly ok: true; readonly cards: readonly PublicCard[] }
  | { readonly ok: false; readonly reason: "unavailable" | "failed" }
> {
  const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
  if (!stored.ok) {
    switch (stored.reason) {
      case "not_found":
        return { ok: true, cards: [] };
      case "unavailable":
        return { ok: false, reason: "unavailable" };
      case "failed":
        return { ok: false, reason: "failed" };
      default:
        return stored.reason satisfies never;
    }
  }
  const refs = cardRefs(did, stored.value);
  const cards = new Map<string, unknown>();
  // A signed-out visit to a full page is up to 100 reads: too slow one after another, and too many at once for the
  // member's PDS, so they go in groups of READS_AT_ONCE.
  const records: PublicRecordRead[] = [];
  for (let start = 0; start < refs.length; start += READS_AT_ONCE) {
    const group = refs.slice(start, start + READS_AT_ONCE);
    records.push(
      ...(await Promise.all(
        group.map((ref) => read(CARD_COLLECTION, ref.rkey)),
      )),
    );
  }
  for (const [index, ref] of refs.entries()) {
    const record = records[index] as PublicRecordRead;
    if (!record.ok) {
      switch (record.reason) {
        case "not_found":
          continue;
        case "unavailable":
          return { ok: false, reason: "unavailable" };
        case "failed":
          return { ok: false, reason: "failed" };
        default:
          return record.reason satisfies never;
      }
    }
    cards.set(ref.uri, record.value);
  }
  return { ok: true, cards: publicCards(did, refs, cards) };
}

/**
 * A member's public profile record (`{}` when they never saved a name or bio) and their page's cards. An account with
 * neither record is not a member here: not_found.
 */
export async function publicMember(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<
  | {
      readonly ok: true;
      readonly profile: unknown;
      readonly cards: readonly PublicCard[];
    }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "unavailable" | "failed";
    }
> {
  const profile = await read(PROFILE_COLLECTION, MAIN_PAGE);
  if (!profile.ok && profile.reason !== "not_found") return profile;
  if (!profile.ok) {
    const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
    if (!stored.ok) return stored;
  }
  const page = await publicPage(did, read);
  return page.ok
    ? { ok: true, profile: profile.ok ? profile.value : {}, cards: page.cards }
    : page;
}
