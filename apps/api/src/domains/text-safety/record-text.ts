// The words and web addresses a record holds, as the text checks read them: every string value except types, record
// and blob links, CIDs and dates.

const SKIPPED = new Set(["$type", "$link", "cid", "mimeType", "createdAt", "publishedAt", "updatedAt", "indexedAt"]);
/** A web address inside words, ended by white space, a quote or a bracket. */
const WEB_ADDRESS = /https?:\/\/[^\s<>"'`()[\]{}]+/giu;
/** Punctuation that ends a sentence rather than an address. */
const TRAILING = /[.,;:!?]+$/u;
/** Records nest a few levels; deeper values are not read. */
const MAX_DEPTH = 24;

export type RecordText = { readonly words: readonly string[]; readonly urls: readonly string[] };

const isWebAddress = (text: string): boolean => /^https?:\/\//i.test(text) && URL.canParse(text);

export function recordText(record: unknown): RecordText {
  const words: string[] = [];
  const urls: string[] = [];
  const visit = (value: unknown, key: string, depth: number): void => {
    if (depth > MAX_DEPTH || SKIPPED.has(key)) return;
    if (typeof value === "string") {
      if (value.startsWith("at://") || value.startsWith("at:space/")) return;
      if (isWebAddress(value)) {
        urls.push(value);
        return;
      }
      words.push(value);
      for (const found of value.matchAll(WEB_ADDRESS)) {
        const address = found[0].replace(TRAILING, "");
        if (isWebAddress(address)) urls.push(address);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const each of value) visit(each, key, depth + 1);
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [field, each] of Object.entries(value)) visit(each, field, depth + 1);
    }
  };
  visit(record, "", 0);
  return { words, urls };
}
