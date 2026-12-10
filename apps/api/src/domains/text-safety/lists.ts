// Known-abuse address and term lists, as vetted sources (the Canadian Centre for Child Protection) hand them to
// platforms, held in memory. An address matches exactly, whatever its scheme, host case, leading www or fragment; a list may give an
// address as the SHA-256 of its key so the list file does not hold the address itself. A term matches as a whole word,
// in any case or character width.
import { createHash } from "node:crypto";

export type SafetyLists = {
  /** Where the lists came from, for logs. */
  readonly source: string;
  /** How many entries the lists hold. */
  readonly size: number;
  readonly addresses: ReadonlySet<string>;
  readonly addressHashes: ReadonlySet<string>;
  readonly terms: RegExp | undefined;
};

export const EMPTY_LISTS: SafetyLists = {
  source: "none",
  size: 0,
  addresses: new Set(),
  addressHashes: new Set(),
  terms: undefined,
};

const SHA256 = /^[0-9a-f]{64}$/;
const MAX_TERM = 200;

/**
 * An address as the lists compare it: host in lowercase, then path and query, with no scheme, fragment or bare root
 * path. An entry without a scheme is read as http.
 */
export function addressKey(raw: string): string | undefined {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(withScheme)) return undefined;
  const url = new URL(withScheme);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return undefined;
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.host}${path}${url.search}`;
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** Folds case and character width, so a full-width or upper-case term reads as the plain one. */
const folded = (text: string) => text.normalize("NFKC").toLowerCase();

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const strings = (value: unknown): readonly string[] | undefined =>
  value === undefined
    ? []
    : Array.isArray(value) && value.every((each) => typeof each === "string")
      ? value
      : undefined;

/** The lists in a list file's JSON, or undefined when anything in it is out of shape. */
export function listsFrom(value: unknown): SafetyLists | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { source, urls, urlSha256, terms } = value as Record<string, unknown>;
  if (typeof source !== "string" || source === "") return undefined;
  const plain = strings(urls);
  const hashed = strings(urlSha256);
  const words = strings(terms);
  if (plain === undefined || hashed === undefined || words === undefined) return undefined;
  const addresses = plain.map(addressKey);
  if (addresses.some((key) => key === undefined)) return undefined;
  if (hashed.some((hash) => !SHA256.test(hash))) return undefined;
  const termList = words.map((word) => folded(word).trim());
  if (termList.some((term) => term === "" || term.length > MAX_TERM)) return undefined;
  return {
    source,
    size: plain.length + hashed.length + termList.length,
    addresses: new Set(addresses as string[]),
    addressHashes: new Set(hashed),
    terms:
      termList.length === 0
        ? undefined
        : new RegExp(`(?<![\\p{L}\\p{N}])(?:${termList.map(escaped).join("|")})(?![\\p{L}\\p{N}])`, "gu"),
  };
}

/** `key` with and without a leading `www.`, since lists and members write either. */
const withAndWithoutWww = (key: string): readonly string[] =>
  key.startsWith("www.") ? [key, key.slice(4)] : [key, `www.${key}`];

/** Whether any of `urls` is on the address list. */
export function blockedAddress(lists: SafetyLists, urls: readonly string[]): boolean {
  if (lists.addresses.size === 0 && lists.addressHashes.size === 0) return false;
  return urls.some((url) => {
    const key = addressKey(url);
    return (
      key !== undefined &&
      withAndWithoutWww(key).some((each) => lists.addresses.has(each) || lists.addressHashes.has(hashOf(each)))
    );
  });
}

/** How many different listed terms `words` hold. */
export function termHits(lists: SafetyLists, words: readonly string[]): number {
  if (lists.terms === undefined) return 0;
  const found = new Set<string>();
  for (const text of words) for (const match of folded(text).matchAll(lists.terms)) found.add(match[0]);
  return found.size;
}
