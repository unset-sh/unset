// The words and web addresses a record holds, as the text checks read them: every string value except types, record
// and blob links, CIDs and dates.

const SKIPPED = new Set(["$type", "$link", "cid", "mimeType", "createdAt", "publishedAt", "updatedAt", "indexedAt"]);
/**
 * A web address inside words, ended by white space, a quote or a bracket: with its scheme, or written as a bare host of
 * two or more labels with an optional port and path, not part of a mail address or a longer name.
 */
const WEB_ADDRESS =
  /https?:\/\/[^\s<>"'`()[\]{}]+|(?<![\p{L}\p{N}@/.:_-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*(?::\d+)?(?:\/[^\s<>"'`()[\]{}]*)?/giu;
/** Punctuation that ends a sentence rather than an address. */
const TRAILING = ".,;:!?";
/** Records nest a few levels; deeper values are not read. */
const MAX_DEPTH = 24;

export type RecordText = { readonly words: readonly string[]; readonly urls: readonly string[] };

function withoutTrailing(address: string): string {
  let end = address.length;
  while (end > 0 && TRAILING.includes(address.charAt(end - 1))) end -= 1;
  return address.slice(0, end);
}

const isWebAddress = (text: string): boolean => /^https?:\/\//i.test(text) && URL.canParse(text);
const isBareAddress = (text: string): boolean => URL.canParse(`http://${text}`);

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
        const address = withoutTrailing(found[0]);
        if (isWebAddress(address) || (!/^https?:/i.test(address) && isBareAddress(address))) urls.push(address);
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
