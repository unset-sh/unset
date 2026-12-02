// What the web-search route calls (docs/roadmap.md "Search and discovery"): one search of the wider web. The
// provider behind it is SearXNG today (adapters/searxng); a paid search API could replace it behind the same port.

/** A query's longest form, in characters. */
export const MAX_QUERY = 256;
/** At most this many results come back. */
export const MAX_RESULTS = 10;

/** One result, already checked: an http(s) link, and text cut to the schema's lengths. */
export type WebResult = { readonly title: string; readonly url: string; readonly snippet: string };

/** `unavailable`: no answer could be had from the provider (off, down, slow or out of contract). */
export type WebSearchPort = (
  query: string,
) => Promise<{ ok: true; results: readonly WebResult[] } | { ok: false; reason: "unavailable" }>;
