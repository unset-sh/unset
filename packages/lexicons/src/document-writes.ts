// The com.atproto.repo.applyWrites list for one save of the caller's page. applyWrites is the diff: each entry is a
// whole record, and a record that did not change is left out. The page record is only the ordered card URIs plus the
// fields already stored, so it is rewritten only when that list grows.
import { TID } from "@atproto/common-web";
import { jsonToLex } from "@atproto/lex-json";
import * as sh from "./generated/sh.ts";

const card = sh.unset.card;
const page = sh.unset.actor.page;

export const CARD_COLLECTION = card.$nsid;
export const PAGE_COLLECTION = page.$nsid;
/** The main page's record key, the lexicon's "self". */
export const MAIN_PAGE = "self";

export type DocumentWrite = {
  readonly op: "create" | "update";
  readonly collection: typeof CARD_COLLECTION | typeof PAGE_COLLECTION;
  readonly rkey: string;
  readonly record: Readonly<Record<string, unknown>>;
};

export type CardWrite = {
  readonly op: "create" | "update";
  readonly rkey: string;
  readonly record: Readonly<Record<string, unknown>>;
};

export type DocumentCommit =
  | { readonly ok: true; readonly writes: readonly DocumentWrite[] }
  | { readonly ok: false; readonly code: "record_invalid" };

function fromJson(value: unknown): unknown {
  return jsonToLex(value as Parameters<typeof jsonToLex>[0]);
}

function storedObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function pageValid(record: Readonly<Record<string, unknown>>): boolean {
  try {
    return page.$safeParse(fromJson({ ...record, $type: PAGE_COLLECTION })).success;
  } catch {
    return false;
  }
}

/** Monotonic in this process so two cards created in one save do not share a TID. */
let previousCardRkey: string | undefined;

/** The next sh.unset.card record key. The lexicon key is `tid` (@atproto/common-web 0.5.17). */
export function nextCardRkey(): string {
  previousCardRkey = TID.nextStr(previousCardRkey);
  return previousCardRkey;
}

/** at://<did>/sh.unset.card/<rkey>. The DID and rkey are the ones this save already accepted. */
export function cardUri(did: string, rkey: string): string {
  return `at://${did}/${CARD_COLLECTION}/${rkey}`;
}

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
  const writes: DocumentWrite[] = input.cards.map((item) => ({
    op: item.op,
    collection: CARD_COLLECTION,
    rkey: item.rkey,
    record: item.record,
  }));
  const created = input.cards.filter((item) => item.op === "create");
  if (created.length === 0) return { ok: true, writes };
  const uris = created.map((item) => cardUri(input.did, item.rkey));
  const next = nextPage(input.existingPage, uris, input.now);
  if (!next.ok) return next;
  writes.push({ op: next.op, collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record: next.record });
  return { ok: true, writes };
}

function nextPage(
  existing: unknown,
  uris: readonly string[],
  now: string,
): { readonly ok: true; readonly op: "create" | "update"; readonly record: Record<string, unknown> } | { readonly ok: false; readonly code: "record_invalid" } {
  const added = uris.map((uri) => ({ uri }));
  if (existing === null) {
    const record = { $type: PAGE_COLLECTION, cards: added, createdAt: now };
    return pageValid(record) ? { ok: true, op: "create", record } : { ok: false, code: "record_invalid" };
  }
  const stored = storedObject(existing);
  if (stored === undefined || !pageValid(stored)) return { ok: false, code: "record_invalid" };
  const cards = Array.isArray(stored.cards) ? stored.cards : [];
  if (cards.length + added.length > 100) return { ok: false, code: "record_invalid" };
  const { $type: _type, ...kept } = stored;
  const createdAt = typeof stored.createdAt === "string" ? stored.createdAt : now;
  const record = { ...kept, $type: PAGE_COLLECTION, cards: [...cards, ...added], createdAt };
  return pageValid(record) ? { ok: true, op: "update", record } : { ok: false, code: "record_invalid" };
}
