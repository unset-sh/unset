import type { Person } from "./people.ts";

// What the web-search route calls (docs/roadmap.md "Search and discovery"): one search of the wider web. The
// provider behind it is SearXNG today (libs/searxng); a paid search API could replace it behind the same port.

/** A query's longest form, in characters. */
export const MAX_QUERY = 256;
/** At most this many results come back. */
export const MAX_RESULTS = 10;
/** The most sources the catalog lists. */
export const MAX_SEARCH_ENGINES = 500;
/**
 * The most sources one search asks: as many as the largest category asks by default ("other"). SearXNG holds it for the
 * ones a query names (deploy/services/searxng/extension/unset_engine_limit.py), and web counts by it.
 */
export const MAX_ENGINES_ASKED = 12;
export const MAX_SEARCH_ENGINE_NAME = 100;
export const SEARCH_CATEGORIES = [
  "web",
  "images",
  "videos",
  "news",
  "map",
  "music",
  "it",
  "science",
  "files",
  "social media",
  "other",
] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
// SearXNG's native time ranges include week.
export const SEARCH_FRESHNESS = ["anytime", "day", "week", "month", "year"] as const;
export type SearchFreshness = (typeof SEARCH_FRESHNESS)[number];
export type SafeSearch = 0 | 1 | 2;
export type SearchFilters = {
  readonly language?: string;
  readonly freshness?: SearchFreshness;
  readonly safeSearch?: SafeSearch;
  readonly engines?: readonly string[];
};
/** A temporary selection of search sources, using their advertised names. Shared boundary check; membership in the current category is checked against capabilities by the route. */
export function isSearchEngineSelection(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_ENGINES_ASKED &&
    value.every(
      (name: unknown) =>
        typeof name === "string" &&
        name.length > 0 &&
        name.length <= MAX_SEARCH_ENGINE_NAME &&
        name === name.trim() &&
        ![...name].some((char) => char === "," || char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127),
    ) &&
    new Set(value).size === value.length
  );
}

export type SearchEngine = {
  readonly name: string;
  readonly defaultEnabled: boolean;
  readonly available: boolean;
  readonly shortcut?: string;
  readonly paging: boolean;
  readonly categories: readonly SearchCategory[];
  readonly languages: readonly string[];
  readonly language: boolean;
  readonly freshness: boolean;
  readonly safeSearch: boolean;
};
export type SearchCapabilities = {
  readonly categories: readonly SearchCategory[];
  readonly media: boolean;
  readonly languages: readonly string[];
  readonly freshness: readonly SearchFreshness[];
  readonly safeSearch: readonly SafeSearch[];
  readonly defaultSafeSearch: SafeSearch;
  readonly engines: readonly SearchEngine[];
};
export const NO_SEARCH_CAPABILITIES: SearchCapabilities = {
  categories: [],
  media: false,
  languages: [],
  freshness: [],
  safeSearch: [],
  defaultSafeSearch: 1,
  engines: [],
};
export type SearchCapabilitiesPort = () => Promise<SearchCapabilities>;
export type SearchMediaPort = (
  path: string,
) => Promise<{ ok: true; bytes: Uint8Array; contentType: string } | { ok: false; reason: "unavailable" }>;

/** One result, already checked: an http(s) link, and text cut to the schema's lengths. */
export type WebResult = {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly engines: readonly string[];
  readonly author?: string;
  readonly publishedAt?: string;
  /** Destinations only: these do not authorize automatic browser loading. */
  readonly imageUrl?: string;
  readonly thumbnailUrl?: string;
  readonly thumbnailProxy?: string;
  readonly previewProxy?: string;
  readonly width?: number;
  readonly height?: number;
  readonly format?: string;
  readonly duration?: string;
};

/** `unavailable`: no answer could be had from the provider (off, down, slow or out of contract). */
export type WebSearchPort = (
  query: string,
  page?: number,
  category?: SearchCategory,
  filters?: SearchFilters,
) => Promise<{ ok: true; results: readonly WebResult[]; partial: boolean } | { ok: false; reason: "unavailable" }>;

/** At most this many people come back from one search. */
export const MAX_PEOPLE = 24;

/** The deepest page of people one may ask for. */
export const MAX_PEOPLE_PAGE = 50;

/** How people are listed after handle prefixes: by their latest profile edit, or by when their profile was made. */
export type PeopleOrder = "updated" | "joined";

/**
 * Members with an unset profile (modules/search/people.ts) whose handle, name or description holds `words`, or every
 * one when it is null, in `order`, leaving out the DIDs in `excluded`: page `page` of MAX_PEOPLE, and whether another
 * follows. Throws when the index cannot answer.
 */
export type PeopleSearchPort = (
  words: string | null,
  excluded: readonly string[],
  page: number,
  order: PeopleOrder,
) => Promise<{ readonly people: readonly Person[]; readonly more: boolean }>;
