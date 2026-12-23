// The words and web addresses a record holds, as the text checks read them: every string value except types, record
// and blob links, CIDs and dates. A string is left out of the words only when all of it is one web address, and left
// out altogether only when all of it is one record link. It reads as deep as an answer from a PDS may nest, and says so when a record goes
// deeper.
import { MOST_LEVELS } from "../../utils/json-depth.ts";

const SKIPPED = new Set(["$type", "$link", "cid", "mimeType", "createdAt", "publishedAt", "updatedAt", "indexedAt"]);
/**
 * A web address inside words, ended by white space, a quote or a bracket: with its scheme, or written as a bare host of
 * two or more labels with an optional port and path, not part of a mail address or a longer name. A browser reads
 * `https:` with any number of slashes after it, or none, as the same address (url.spec.whatwg.org, "special authority
 * ignore slashes state"), so none is asked for here.
 */
const WEB_ADDRESS =
  /https?:[^\s<>"'`()[\]{}]+|(?<![\p{L}\p{N}@/.:_-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*(?::\d+)?(?:\/[^\s<>"'`()[\]{}]*)?/giu;
/** One record link and nothing else: `at://` or `at:space/`, a DID, then path segments. */
const RECORD_LINK = /^at:(?:\/\/|space\/)did:[a-z]+:[\w.:%-]+(?:\/[\w.:~%-]+)*$/;
/** Punctuation that ends a sentence rather than an address. */
const TRAILING = ".,;:!?";

export type RecordText = {
  readonly words: readonly string[];
  readonly urls: readonly string[];
  /** Set when the record nests deeper than is read, so words or addresses may be missing. */
  readonly tooDeep?: true;
};

function withoutTrailing(address: string): string {
  let end = address.length;
  while (end > 0 && TRAILING.includes(address.charAt(end - 1))) end -= 1;
  return address.slice(0, end);
}

const isWebAddress = (text: string): boolean => /^https?:/i.test(text) && URL.canParse(text);
const isBareAddress = (text: string): boolean => URL.canParse(`http://${text}`);

export function recordText(record: unknown): RecordText {
  const words: string[] = [];
  const urls: string[] = [];
  let tooDeep = false;
  const visit = (value: unknown, key: string, depth: number): void => {
    if (SKIPPED.has(key)) return;
    if (typeof value === "string") {
      if (RECORD_LINK.test(value)) return;
      const found = [...value.matchAll(WEB_ADDRESS)]
        .map((match) => withoutTrailing(match[0]))
        .filter((address) => (/^https?:/i.test(address) ? isWebAddress(address) : isBareAddress(address)));
      urls.push(...found);
      const whole = isWebAddress(value) && !/\s/.test(value);
      if (whole && found[0] === value) return;
      // An address may hold a bracket or a quote, which ends one inside words.
      if (whole) urls.push(value);
      words.push(value);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    if (depth === MOST_LEVELS) {
      tooDeep = true;
      return;
    }
    if (Array.isArray(value)) {
      for (const each of value) visit(each, key, depth + 1);
      return;
    }
    for (const [field, each] of Object.entries(value)) visit(each, field, depth + 1);
  };
  visit(record, "", 0);
  return { words, urls, ...(tooDeep ? { tooDeep } : {}) };
}
