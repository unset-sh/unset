// The com.atproto.repo.applyWrites list for one save of the caller's page. applyWrites is the diff: each entry is a
// whole record, and a record that did not change is left out. The page record is the ordered card entries plus the
// fields already stored, so it is rewritten only when that list grows. Stored entries are kept as they are, their
// layout included; a new card is appended with no layout, which readers place in the next free full-width row.
import { CARD_COLLECTION, parsedPage } from "./public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "./visibility.ts";

export type CardWrite = {
  readonly op: "create" | "update";
  readonly rkey: string;
  readonly record: Readonly<Record<string, unknown>>;
};

export type DocumentWrite = CardWrite & { readonly collection: typeof CARD_COLLECTION | typeof PAGE_COLLECTION };

/** Why the page cannot list the new cards: it already holds the lexicon's 100, or the stored page is not valid. */
export type PageRefusal = "page_full" | "page_invalid";

export type DocumentCommit =
  { readonly ok: true; readonly writes: readonly DocumentWrite[] } | { readonly ok: false; readonly code: PageRefusal };

/** The lexicon's cap on a page's cards (packages/lexicons/lexicons/sh/unset/actor/page.json, `maxLength`). */
const PAGE_CARDS = 100;

/**
 * One commit. Card writes are copied in order. The page is appended only when a card is created: a first page is
 * `createdAt` and the new URIs, and a page that already exists keeps visibility and every other field.
 */
export function documentCommit(input: {
  readonly did: string;
  readonly existingPage: unknown;
  readonly cards: readonly CardWrite[];
  readonly now: string;
}): DocumentCommit {
  const writes: DocumentWrite[] = input.cards.map((item) => ({ ...item, collection: CARD_COLLECTION }));
  const added = input.cards
    .filter((item) => item.op === "create")
    .map((item) => ({ uri: `at://${input.did}/${CARD_COLLECTION}/${item.rkey}` }));
  if (added.length === 0) return { ok: true, writes };
  const next = nextPage(input.existingPage, added, input.now);
  if (!next.ok) return next;
  writes.push({ op: next.op, collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: next.record });
  return { ok: true, writes };
}

function nextPage(
  existing: unknown,
  added: readonly { readonly uri: string }[],
  now: string,
):
  | { readonly ok: true; readonly op: "create" | "update"; readonly record: Record<string, unknown> }
  | { readonly ok: false; readonly code: PageRefusal } {
  if (existing !== null && parsedPage(existing) === undefined) return { ok: false, code: "page_invalid" };
  const { $type: _type, ...kept } = existing === null ? {} : (existing as Record<string, unknown>);
  const cards: readonly unknown[] = Array.isArray(kept.cards) ? kept.cards : [];
  if (cards.length + added.length > PAGE_CARDS) return { ok: false, code: "page_full" };
  const createdAt = typeof kept.createdAt === "string" ? kept.createdAt : now;
  const record = { ...kept, $type: PAGE_COLLECTION, cards: [...cards, ...added], createdAt };
  if (parsedPage(record) === undefined) return { ok: false, code: "page_invalid" };
  return { ok: true, op: existing === null ? "create" : "update", record };
}
