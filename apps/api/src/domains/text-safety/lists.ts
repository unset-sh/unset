// Known-abuse address and term lists, as vetted sources (the Canadian Centre for Child Protection) hand them to
// platforms, held in memory. An address matches exactly, whatever its scheme, host case, leading www or fragment; a list may give an
// address as the SHA-256 of its key so the list file does not hold the address itself. A term matches as a whole word,
// in any case or character width, through invisible characters, accents and Cyrillic or Greek look-alike letters.
import { createHash } from "node:crypto";
import { LOOK_ALIKES } from "./confusables.ts";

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
 * An address as the lists compare it: host in lowercase without a trailing dot, then path and query, with no scheme,
 * fragment or bare root path. An entry without a scheme is read as http.
 */
export function addressKey(raw: string): string | undefined {
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `http://${raw}`;
  if (!URL.canParse(withScheme)) return undefined;
  const url = new URL(withScheme);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return undefined;
  const path = url.pathname === "/" ? "" : url.pathname;
  let end = url.hostname.length;
  while (url.hostname[end - 1] === ".") end -= 1;
  const port = url.port === "" ? "" : `:${url.port}`;
  return `${url.hostname.slice(0, end)}${port}${path}${url.search}`;
}

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const ACCENTS = /[\u0300-\u036f]/g;
/** The look-alike table in lower case, so a letter and its capital fold to the same Latin letter. */
const LOWER_LOOK_ALIKES = new Map<string, string>();
for (const [letter, latin] of LOOK_ALIKES)
  if (letter === letter.toLowerCase() || !LOWER_LOOK_ALIKES.has(letter.toLowerCase()))
    LOWER_LOOK_ALIKES.set(letter.toLowerCase(), latin.toLowerCase());
const LOOK_ALIKE = new RegExp(`[${[...LOWER_LOOK_ALIKES.keys()].join("")}]`, "gu");

/**
 * Folds width, accents (U+0300 to U+036F), look-alike letters and case, so `pаypal` with a Cyrillic а or `páypal` reads as
 * `paypal`. Invisible characters become `gap`: `""` reads `pa\u200bypal` as `paypal`, `" "` keeps a word they separate.
 * Terms and text are folded alike; other scripts' marks stay, so their words keep apart.
 */
const folded = (text: string, gap = "") =>
  text
    .normalize("NFKC")
    .replace(IGNORABLE, gap)
    .toLowerCase()
    .normalize("NFD")
    .replace(ACCENTS, "")
    .replace(LOOK_ALIKE, (letter) => LOWER_LOOK_ALIKES.get(letter) ?? letter)
    .normalize("NFC");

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
        : new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${termList.map(escaped).join("|")})(?![\\p{L}\\p{M}\\p{N}])`, "gu"),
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
  for (const text of words)
    for (const gap of ["", " "]) for (const match of folded(text, gap).matchAll(lists.terms)) found.add(match[0]);
  return found.size;
}
