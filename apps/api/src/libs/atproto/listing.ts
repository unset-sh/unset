// Reading a paged listing whole (records, members) from a server we do not run. bounded-fetch.ts caps each
// answer; this bounds their sum. A listing past a bound, or one that never ends, throws, so a caller answers it as a
// server it cannot reach and never takes part of a list for the whole.
import { BodyTooLargeError } from "@unset-sh/server-kit";
import type { Json } from "./as-sent.ts";

/** What a read may still take. Each page takes from it, so listings that share one share the bound. */
export type Allowance = {
  /** Roughly the bytes of memory the parsed answers fill (`weigh`). */
  memory: number;
  records: number;
};

/**
 * For one listing. A page's 100 cards of text at the lexicon's limit (80,000 bytes) fill 8 MB, and 10,000 follows or
 * pictures 5 to 8 MB, so an ordinary member stays far below. The API has 1 GB for every request together.
 */
export const listingAllowance = (): Allowance => ({ memory: 16 * 1024 * 1024, records: 10_000 });

const QUOTE = 0x22;
const COMMA = 0x2c;
const BACKSLASH = 0x5c;
const OPEN_ARRAY = 0x5b;
const OPEN_OBJECT = 0x7b;

/**
 * Roughly the memory a JSON text fills once parsed. Its length alone says little: `[]` is 2 bytes of text and 72 of
 * memory. Measured on Bun 1.4.5, the most a hostile text filled was three times this.
 */
function weigh(text: string): number {
  let weight = text.length;
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === BACKSLASH) at += 1;
    else if (code === QUOTE) quoted = !quoted;
    else if (quoted) continue;
    else if (code === OPEN_ARRAY || code === OPEN_OBJECT) weight += 64;
    else if (code === COMMA) weight += 8;
  }
  return weight;
}

/** `response` once `left` has room for its answer, taken from there before anything parses it. A refusal is let through. */
export async function charge(response: Response, left: Allowance): Promise<Response> {
  if (!response.ok) return response;
  const text = await response.text();
  left.memory -= weigh(text);
  if (left.memory < 0) throw new Error("The answers are larger than this read allows");
  const { status, statusText, headers } = response;
  return new Response(text, { status, statusText, headers });
}

/** What one page is asked for with. */
export type PageQuery = { readonly limit: number; readonly cursor?: string };

/** How many entries a page is asked for, and the smaller numbers tried when the answer is too large (bounded-fetch.ts). */
const PAGE_LIMITS = [100, 10, 1] as const;

/** One page as a server answered it, nothing in it checked. */
export type Page = { readonly entries: unknown; readonly cursor?: unknown };

/** Whether an answer went past the cap. The official client wraps what its fetch throws. */
export function isTooLarge(error: unknown): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth += 1)
    if (at instanceof BodyTooLargeError) return true;
  return false;
}

/** The cursor a page leads on with, or undefined at the end. One that is no text would hide the pages after it. */
export function cursorOf(next: unknown): string | undefined {
  if (next !== undefined && typeof next !== "string") throw new Error("The answer holds a cursor that is none");
  return next === "" ? undefined : next;
}

/** A listing whose last page does not say it is the last, for a caller that has to know. */
export class UnclearEndError extends Error {
  override readonly name = "UnclearEndError";
}

/** One page. An entry too large for any answer throws, so a listing is never taken for whole without it. */
async function askPage(ask: (page: PageQuery) => Promise<Page>, cursor: string | undefined): Promise<Page> {
  let refused: unknown;
  for (const limit of PAGE_LIMITS) {
    try {
      return await ask(cursor === undefined ? { limit } : { limit, cursor });
    } catch (error) {
      if (!isTooLarge(error)) throw error;
      refused = error;
    }
  }
  throw refused;
}

/**
 * The entries of each page of a listing. `ask` answers one page, its size taken from `left` (`charge`). An entry that
 * does not say what it is about (`names`) throws: left out, the listing would be taken for whole without it. What else
 * an entry holds is for the caller to judge. The listing ends at a page without
 * a cursor (atproto.com/specs/xrpc, "Cursors and Pagination"), or at an empty page that repeats the cursor it was asked
 * with; any other repeated cursor would never end. With `clearEnd`, for a caller that takes what is not listed for
 * deleted, only a page without a cursor ends it: an empty or repeated one throws an UnclearEndError.
 */
export async function* pagesOf(
  ask: (page: PageQuery) => Promise<Page>,
  names: (entry: Json) => boolean,
  left: Allowance,
  clearEnd = false,
): AsyncGenerator<readonly Json[]> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  // Pages hold up to 100 entries; twice as many as that takes leaves room for short ones, and none for endless ones.
  const pages = 1 + Math.ceil(left.records / 50);
  for (let page = 0; page < pages; page += 1) {
    const answer = await askPage(ask, cursor);
    const entries: unknown = answer.entries;
    if (!Array.isArray(entries)) throw new Error("The answer holds no list");
    const next = cursorOf(answer.cursor);
    left.records -= entries.length;
    if (left.records < 0) throw new Error("The listing is longer than this read allows");
    const usable = (entry: unknown): entry is Json =>
      typeof entry === "object" && entry !== null && names(entry as Json);
    if (!entries.every(usable)) throw new Error("The listing holds an entry that names nothing");
    // First, so a caller that has enough by then may stop, whatever the end is.
    yield entries;
    if (clearEnd && answer.cursor === "") throw new UnclearEndError("The listing gave an empty cursor");
    if (next === undefined || (!clearEnd && entries.length === 0 && next === cursor)) return;
    if (seen.has(next)) throw new UnclearEndError("The listing repeated a cursor");
    seen.add(next);
    cursor = next;
  }
  throw new Error("The listing has too many pages");
}
