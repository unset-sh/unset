// The cards an unsigned visitor sees on an account's main page, every kind this version knows (card-kinds.ts), and
// the markdown ones alone as documents. Name and description stay on the profile record and are not chosen here. The visibility setting does not hide them: it is advisory for now (Alex, 2026-11-30), and
// a signed-out visitor may see the full public profile page. This may change when AT Protocol spaces arrive.
import { fromJson, sh } from "@unset-sh/lexicons";
import { type CardBody, cardBody } from "./card-kinds.ts";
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

export type PublicDocument = { readonly text: string; readonly layout?: CardLayout };
/** One card as a reader shows it, with its cell on the page when it has one. */
export type PublicCard = CardBody & { readonly layout?: CardLayout };
export type PublicRecordRead =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };

type CardRef = { readonly uri: string; readonly rkey: string; readonly layout?: CardLayout };

/** at://<did>/sh.unset.card/<rkey>, with no query or fragment. Anything else is not this account's card. */
export function cardRef(did: string, uri: string): CardRef | undefined {
  if (!uri.startsWith("at://") || /[?#]/.test(uri)) return undefined;
  const [authority, collection, rkey, ...rest] = uri.slice("at://".length).split("/");
  if (authority !== did || collection !== CARD_COLLECTION || !rkey || rest.length !== 0) return undefined;
  return { uri, rkey };
}

/** The stored page as the lexicon reads it, or undefined when it breaks the lexicon. */
export function parsedPage(stored: unknown) {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return undefined;
  try {
    const result = page.$safeParse(fromJson({ ...stored, $type: PAGE_COLLECTION }));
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

function parsedCard(stored: unknown) {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return undefined;
  try {
    const result = card.$safeParse(fromJson({ ...stored, $type: CARD_COLLECTION }));
    return result.success ? result.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a reader shows for the named cards, in that order. A kind this version does not know, a card that breaks the
 * lexicon or has nothing to show, and a missing value are skipped.
 */
function publicCards(refs: readonly CardRef[], cards: ReadonlyMap<string, unknown>): readonly PublicCard[] {
  const shown: PublicCard[] = [];
  for (const ref of refs) {
    const record = parsedCard(cards.get(ref.uri));
    const body = record === undefined ? undefined : cardBody(record);
    if (body === undefined) continue;
    shown.push(ref.layout === undefined ? body : { ...body, layout: ref.layout });
  }
  return shown;
}

/**
 * The main page's cards, and its markdown cards alone as `documents`, which web still reads. A missing page is
 * empty. A page or card the PDS could not return fails the read, so an outage is not shown as a page with cards
 * missing. A card that is not there is skipped. The cards are read in parallel.
 */
export async function publicPage(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<
  | { readonly ok: true; readonly cards: readonly PublicCard[]; readonly documents: readonly PublicDocument[] }
  | { readonly ok: false; readonly reason: "unavailable" | "failed" }
> {
  const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
  if (!stored.ok) {
    switch (stored.reason) {
      case "not_found":
        return { ok: true, cards: [], documents: [] };
      case "unavailable":
        return { ok: false, reason: "unavailable" };
      case "failed":
        return { ok: false, reason: "failed" };
      default:
        return stored.reason satisfies never;
    }
  }
  const refs = cardRefs(did, stored.value);
  // All cards at once: one at a time, a full page (100 cards) took 100 round trips to the PDS per view.
  const reads = await Promise.all(refs.map(async (ref) => ({ ref, record: await read(CARD_COLLECTION, ref.rkey) })));
  const cards = new Map<string, unknown>();
  for (const { ref, record } of reads) {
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
  const shown = publicCards(refs, cards);
  const documents = shown.flatMap((card) =>
    card.kind !== "text"
      ? []
      : [card.layout === undefined ? { text: card.text } : { text: card.text, layout: card.layout }],
  );
  return { ok: true, cards: shown, documents };
}
