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
export type SearchCapabilitiesPort = () => Promise<{ categories: readonly SearchCategory[]; media: boolean }>;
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
) => Promise<{ ok: true; results: readonly WebResult[]; partial: boolean } | { ok: false; reason: "unavailable" }>;

/** At most this many people come back from one search. */
export const MAX_PEOPLE = 24;

/**
 * Members with an unset profile (domains/profile/people.ts) whose handle or name holds `words`, or the latest
 * profile edits when it is null. Throws when the index cannot answer.
 */
export type PeopleSearchPort = (words: string | null) => Promise<readonly Person[]>;
