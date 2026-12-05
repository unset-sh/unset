import type { Person } from "../../domains/profile/people.ts";

// What the web-search route calls (docs/roadmap.md "Search and discovery"): one search of the wider web. The
// provider behind it is SearXNG today (adapters/searxng); a paid search API could replace it behind the same port.

/** A query's longest form, in characters. */
export const MAX_QUERY = 256;
/** At most this many results come back. */
export const MAX_RESULTS = 10;
export const SEARCH_CATEGORIES = ["web", "images", "videos", "news"] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];
export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const SEARCH_FRESHNESS = ["anytime", "day", "month", "year"] as const;
export type SearchFreshness = (typeof SEARCH_FRESHNESS)[number];
export type SafeSearch = 0 | 1 | 2;
export type SearchFilters = {
  readonly language?: string;
  readonly freshness?: SearchFreshness;
  readonly safeSearch?: SafeSearch;
};
export type SearchEngine = {
  readonly name: string;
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

/**
 * Members with an unset profile (domains/profile/people.ts) whose handle or name holds `words`, or the latest
 * profile edits when it is null. Throws when the index cannot answer.
 */
export type PeopleSearchPort = (words: string | null) => Promise<readonly Person[]>;
