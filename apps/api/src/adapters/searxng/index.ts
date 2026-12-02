// Web search through our own SearXNG (deploy/services/searxng), its JSON API: `GET /search?q=…&format=json`
// (https://docs.searxng.org/dev/search_api.html, read 2026-12-02). The fetch it is given is the egress guard's, under
// an internal policy for SearXNG's one origin, so the time, size, no-redirect and content-type limits are the guard's.
// SearXNG is trusted to search, not to be right: every result is checked before it leaves this adapter.
import type { Fetch } from "../egress/index.ts";
import { MAX_QUERY, MAX_RESULTS, type WebResult, type WebSearchPort } from "../../modules/search/service.ts";

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" ? value.trim().slice(0, max) : null;

/** An absolute http(s) URL, as the URL parser writes it; anything else (javascript:, data:, relative) is no link. */
function link(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return (url.protocol === "http:" || url.protocol === "https:") && url.href.length <= 2048 ? url.href : null;
}

/** The checked results of one SearXNG answer, at most MAX_RESULTS, or null when the answer is out of contract. */
export function resultsOf(body: unknown): WebResult[] | null {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return null;
  const kept: WebResult[] = [];
  for (const entry of results as { title?: unknown; url?: unknown; content?: unknown }[]) {
    const url = link(entry?.url);
    const title = text(entry?.title, 200);
    if (url === null || title === null || title === "") continue;
    kept.push({ title, url, snippet: text(entry?.content, 500) ?? "" });
    if (kept.length === MAX_RESULTS) break;
  }
  return kept;
}

export function createWebSearch(options: { readonly origin: string; readonly fetch: Fetch }): WebSearchPort {
  return async (query) => {
    if (query.length === 0 || query.length > MAX_QUERY) return { ok: false, reason: "unavailable" };
    const url = new URL("/search", options.origin);
    url.search = new URLSearchParams({ q: query, format: "json" }).toString();
    try {
      const response = await options.fetch(url.href);
      if (response.status !== 200) return { ok: false, reason: "unavailable" };
      const results = resultsOf(await response.json());
      return results === null ? { ok: false, reason: "unavailable" } : { ok: true, results };
    } catch {
      // A refusal of the guard (time, size, type) or a body that is not JSON. The query is not logged.
      return { ok: false, reason: "unavailable" };
    }
  };
}
