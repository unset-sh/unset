// The markdown cards an unsigned visitor sees on an account's main page. The page record lists every card kind;
// this slice keeps sh.unset.md.defs#document and skips the rest. Name and description stay on the profile record
// and are not chosen here. A page that is not public shows no cards: signed-in, owner-only, and an unknown
// visibility are owner-only to an unsigned reader. The records stay public on the network; this is presentation.
// The visibility setting is otherwise advisory (Alex, 2026-11-30); this card listing is the one place that reads it.
import { fromJson, sh } from "@unset-sh/lexicons";
import { parseDocument } from "../image/document.ts";
import { MAIN_PAGE, PAGE_COLLECTION, readVisibility } from "./visibility.ts";

const card = sh.unset.card;
const page = sh.unset.actor.page;

export const CARD_COLLECTION = card.$nsid;
export const DOCUMENT_TYPE = "sh.unset.md.defs#document";

export type PublicDocument = { readonly text: string };
export type PublicRecordRead =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };

type CardRef = { readonly uri: string; readonly rkey: string };

/** at://<did>/sh.unset.card/<rkey>, with no query or fragment. Anything else is not this account's card. */
function cardRef(did: string, uri: string): CardRef | undefined {
  if (!uri.startsWith("at://") || /[?#]/.test(uri)) return undefined;
  const [authority, collection, rkey, ...rest] = uri.slice("at://".length).split("/");
  if (authority !== did || collection !== CARD_COLLECTION || !rkey || rest.length !== 0) return undefined;
  return { uri, rkey };
}

function parsedPage(stored: unknown) {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return undefined;
  try {
    const result = page.$safeParse(fromJson({ ...stored, $type: PAGE_COLLECTION }));
    return result.success ? result.value : undefined;
  } catch {
    return undefined;
  }
}

/** Card addresses on the main page, in order, each once, whatever its visibility. */
export function ownerCardRefs(did: string, stored: unknown): readonly CardRef[] {
  const record = parsedPage(stored);
  if (record?.cards === undefined) return [];
  const seen = new Set<string>();
  const refs: CardRef[] = [];
  for (const entry of record.cards) {
    if (seen.has(entry.uri)) continue;
    const ref = cardRef(did, entry.uri);
    if (ref === undefined) continue;
    seen.add(entry.uri);
    refs.push(ref);
  }
  return refs;
}

/** Card addresses the main page shows to everyone, in order, each once. A page that is not public names none. */
export function publicCardRefs(did: string, stored: unknown): readonly CardRef[] {
  if (readVisibility(stored) !== "public") return [];
  return ownerCardRefs(did, stored);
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
    documents.push({ text: parsed.document.text });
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
  const refs = publicCardRefs(did, stored.value);
  const cards = new Map<string, unknown>();
  for (const ref of refs) {
    const record = await read(CARD_COLLECTION, ref.rkey);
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
