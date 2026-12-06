// Web search through our own SearXNG (deploy/services/searxng), its JSON API: `GET /search?q=…&format=json`
// (https://docs.searxng.org/dev/search_api.html, read 2026-12-02). The fetch it is given is the egress guard's, under
// an internal policy for SearXNG's one origin, so the time, size, no-redirect and content-type limits are the guard's.
// SearXNG is trusted to search, not to be right: every result is checked before it leaves this adapter.
import type { Fetch } from "../egress/index.ts";
import { MAX_QUERY, MAX_RESULTS, type WebResult, type WebSearchPort } from "../../modules/search/contracts.ts";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };

/** Plain text: some engines send markup and entities in titles and snippets, which would show up raw. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name: string) => ENTITIES[name] ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * An absolute http(s) URL on a public-looking host, as the URL parser writes it. Anything else is no link:
 * javascript:, data:, relative, and single-label hosts such as `http://go/v1/…`, an engine's own redirect that
 * SearXNG failed to unwrap.
 */
function link(value: unknown): URL | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname.includes(".") || url.hostname.endsWith(".")) return null;
  return url.href.length <= 2048 ? url : null;
}

/** Two engines often find the same page, with or without www., a trailing slash, or a fragment. */
const samePage = (url: URL): string =>
  `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;

/** The checked results of one SearXNG answer, at most MAX_RESULTS, or null when the answer is out of contract. */
export function resultsOf(body: unknown): WebResult[] | null {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return null;
  const kept: WebResult[] = [];
  const seen = new Set<string>();
  for (const entry of results as { title?: unknown; url?: unknown; content?: unknown }[]) {
    const url = link(entry?.url);
    const title = text(entry?.title, 200);
    if (url === null || title === null || title === "" || seen.has(samePage(url))) continue;
    seen.add(samePage(url));
    kept.push({ title, url: url.href, snippet: text(entry?.content, 500) ?? "" });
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
