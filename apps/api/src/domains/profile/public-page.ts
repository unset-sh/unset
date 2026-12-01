// The markdown cards an unsigned visitor sees on an account's main page. The page record lists every card kind;
// this slice keeps sh.unset.md.defs#document and skips the rest. Name and description stay on the profile record
// and are not chosen here. The visibility setting does not hide them: it is advisory for now (Alex, 2026-11-30), and
// a signed-out visitor may see the full public profile page. This may change when AT Protocol spaces arrive.
import { fromJson, sh } from "@unset-sh/lexicons";
import { parseDocument } from "../image/document.ts";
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

/** Markdown documents for the named cards, in that order. Another kind, a broken document, or a missing value is skipped. */
export function markdownDocuments(
  refs: readonly CardRef[],
  cards: ReadonlyMap<string, unknown>,
): readonly PublicDocument[] {
  const documents: PublicDocument[] = [];
  for (const ref of refs) {
    const stored = cards.get(ref.uri);
    if (stored === undefined) continue;
    const record = parsedCard(stored);
    if (record === undefined || record.content.$type !== DOCUMENT_TYPE) continue;
    const parsed = parseDocument(record.content);
    if (!parsed.ok || parsed.document.text.trim() === "") continue;
    documents.push(
      ref.layout === undefined ? { text: parsed.document.text } : { text: parsed.document.text, layout: ref.layout },
    );
  }
  return documents;
}

/**
 * The main page's markdown cards. A missing page is an empty list. A page or card the PDS could not return fails
 * the read, so an outage is not shown as a page with cards missing. A card that is not there is skipped.
 */
export async function publicDocuments(
  did: string,
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<
  | { readonly ok: true; readonly documents: readonly PublicDocument[] }
  | { readonly ok: false; readonly reason: "unavailable" | "failed" }
> {
  const stored = await read(PAGE_COLLECTION, MAIN_PAGE);
  if (!stored.ok) {
    switch (stored.reason) {
      case "not_found":
        return { ok: true, documents: [] };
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
  // All at once: a signed-out visit to a full page is up to 100 reads, too slow one after another.
  const records = await Promise.all(refs.map((ref) => read(CARD_COLLECTION, ref.rkey)));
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
  return { ok: true, documents: markdownDocuments(refs, cards) };
}
