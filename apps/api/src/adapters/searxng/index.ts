// Web search through our own SearXNG (deploy/services/searxng), its JSON API: `GET /search?q=…&format=json`
// (https://docs.searxng.org/dev/search_api.html, read 2026-12-02). The fetch it is given is the egress guard's, under
// an internal policy for SearXNG's one origin, so the time, size, no-redirect and content-type limits are the guard's.
// SearXNG is trusted to search, not to be right: every result is checked before it leaves this adapter.
import { classifyAddress, isInternalName, type Fetch } from "../egress/index.ts";
import {
  MAX_QUERY,
  MAX_SEARCH_ENGINES,
  MAX_RESULTS,
  MAX_MEDIA_BYTES,
  SEARCH_CATEGORIES,
  SEARCH_FRESHNESS,
  isSearchEngineSelection,
  NO_SEARCH_CAPABILITIES,
  type SearchEngine,
  type SearchCategory,
  type SearchCapabilities,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebResult,
  type WebSearchPort,
} from "../../modules/search/contracts.ts";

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
  if (!url.hostname.includes(".") || url.hostname.endsWith(".") || url.username || url.password) return null;
  return url.href.length <= 2048 ? url : null;
}

/** Native paths only; SearXNG authenticates the HMAC. No secret leaves that service. */
export function imageProxy(value: unknown): { path: string; original: URL } | null {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    !value.startsWith("/image?") ||
    [...value].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === "\\")
  )
    return null;
  const url = new URL(value, "https://searxng.invalid");
  if (url.pathname !== "/image" || url.hash || [...url.searchParams.keys()].length !== 2) return null;
  if (!/^[a-f0-9]{64}$/.test(url.searchParams.get("h") ?? "")) return null;
  const original = link(url.searchParams.get("url"));
  if (
    !original ||
    isInternalName(original.hostname) ||
    (/^[\d.]+$/.test(original.hostname) && classifyAddress(original.hostname) !== "public")
  )
    return null;
  // This is syntax/literal validation. SearXNG's outbound network must separately deny private DNS/redirect targets.
  return { path: url.pathname + url.search, original };
}

const dimension = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 100000 ? value : undefined;

/** Two engines often find the same page, with or without www., a trailing slash, or a fragment. */
const samePage = (url: URL): string =>
  `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;

/** ASVS 2.2.1: validate each upstream field without discarding usable neighbours for optional bad data. */
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function engineNames(merged: unknown, fallback?: unknown): string[] {
  const names = new Map<string, string>();
  for (const value of Array.isArray(merged) ? merged : []) {
    if (typeof value !== "string") continue;
    const name = value.trim();
    if (name && name.length <= 100 && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    if (names.size === 50) break;
  }
  if (names.size === 0 && typeof fallback === "string" && fallback.trim().length <= 100 && fallback.trim()) {
    names.set(fallback.trim().toLowerCase(), fallback.trim());
  }
  return [...names.values()];
}

function publishedAt(value: unknown): string | undefined {
  // The pinned JSON encoder emits datetime.isoformat(), including naive UTC timestamps.
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)
  )
    return;
  const day = value.slice(0, 10);
  const calendarDate = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) return;
  const date = new Date(
    value.length === 10 ? `${value}T00:00:00Z` : /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`,
  );
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** The checked results of one SearXNG answer, at most MAX_RESULTS, or null when the answer is out of contract. */
export function resultsOf(body: unknown, category: SearchCategory = "web"): WebResult[] | null {
  const results = record(body)?.results;
  if (!Array.isArray(results)) return null;
  const kept: WebResult[] = [];
  const seen = new Map<string, number>();
  for (const value of results) {
    const entry = record(value);
    if (entry === null) continue;
    const url = link(entry.url);
    const title = text(entry.title, 200);
    if (url === null || title === null || title === "") continue;
    const engines = engineNames(entry.engines, entry.engine);
    const key = category === "images" ? `${samePage(url)}|${String(entry.img_src ?? "")}` : samePage(url);
    const previous = seen.get(key);
    if (previous !== undefined) {
      const first = kept[previous];
      if (first) kept[previous] = { ...first, engines: engineNames([...first.engines, ...engines]) };
      continue;
    }
    // Once the display limit is reached, still merge provenance for already-kept results.
    if (kept.length === MAX_RESULTS) continue;
    seen.set(key, kept.length);
    const author = text(entry.author, 200);
    const date = publishedAt(entry.publishedDate);
    const previewProxy = imageProxy(entry.img_src);
    const thumbnailSource = entry.thumbnail_src || entry.thumbnail;
    const thumbnailProxy = imageProxy(thumbnailSource);
    const image = previewProxy?.original ?? link(entry.img_src);
    const thumbnail = thumbnailProxy?.original ?? link(thumbnailSource);
    const resolution =
      typeof entry.resolution === "string" ? /^(\d{1,6})\s*x\s*(\d{1,6})$/.exec(entry.resolution) : null;
    const width = dimension(entry.width) ?? dimension(resolution ? Number(resolution[1]) : undefined);
    const height = dimension(entry.height) ?? dimension(resolution ? Number(resolution[2]) : undefined);
    const format = text(entry.img_format, 30);
    const duration =
      text(entry.duration ?? entry.length, 40) ??
      (typeof entry.length === "number" && Number.isFinite(entry.length) && entry.length >= 0 && entry.length <= 864000
        ? `${Math.floor(entry.length / 60)}:${String(Math.floor(entry.length % 60)).padStart(2, "0")}`
        : null);
    kept.push({
      title,
      url: url.href,
      snippet: text(entry.content, 500) ?? "",
      engines,
      ...(author ? { author } : {}),
      ...(date ? { publishedAt: date } : {}),
      ...(image ? { imageUrl: image.href } : {}),
      ...(thumbnail ? { thumbnailUrl: thumbnail.href } : {}),
      ...(previewProxy ? { previewProxy: previewProxy.path } : {}),
      ...(thumbnailProxy ? { thumbnailProxy: thumbnailProxy.path } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(format ? { format } : {}),
      ...(duration ? { duration } : {}),
    });
  }
  return results.length > 0 && kept.length === 0 ? null : kept;
}

export function createWebSearch(options: { readonly origin: string; readonly fetch: Fetch }): WebSearchPort {
  return async (query, page = 1, category = "web", filters = {}) => {
    if (
      (filters.engines !== undefined && !isSearchEngineSelection(filters.engines)) ||
      (filters.language !== undefined &&
        (typeof filters.language !== "string" ||
          filters.language.length > 35 ||
          !/^(default|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/.test(filters.language))) ||
      (filters.freshness !== undefined && !SEARCH_FRESHNESS.includes(filters.freshness)) ||
      (filters.safeSearch !== undefined &&
        filters.safeSearch !== 0 &&
        filters.safeSearch !== 1 &&
        filters.safeSearch !== 2)
    )
      return { ok: false, reason: "unavailable" };
    if (!SEARCH_CATEGORIES.includes(category)) return { ok: false, reason: "unavailable" };
    if (query.trim().length === 0 || query.length > MAX_QUERY || !Number.isInteger(page) || page < 1 || page > 100)
      return { ok: false, reason: "unavailable" };
    const url = new URL("/search", options.origin);
    url.search = new URLSearchParams({
      q: query,
      format: "json",
      // Native parse_generic unions categories with explicit engines. Omit categories for an exact source selection.
      // https://github.com/searxng/searxng/blob/21ec6283b/searx/webadapter.py (checked 2026-12-05).
      ...(filters.engines === undefined
        ? { categories: category === "web" ? "general" : category }
        : { engines: filters.engines.join(",") }),
    }).toString();
    if (page > 1) url.searchParams.set("pageno", String(page));
    if (filters.language !== undefined && filters.language !== "default")
      url.searchParams.set("language", filters.language);
    if (filters.freshness !== undefined && filters.freshness !== "anytime")
      url.searchParams.set("time_range", filters.freshness);
    if (filters.safeSearch !== undefined) url.searchParams.set("safesearch", String(filters.safeSearch));
    try {
      const response = await options.fetch(url.href);
      if (response.status !== 200) return { ok: false, reason: "unavailable" };
      const body: unknown = await response.json();
      const results = resultsOf(body, category);
      // Pinned SearXNG 21ec6283b webutils.get_json_response emits [engine, translated-error] pairs.
      // https://github.com/searxng/searxng/blob/21ec6283b/searx/webutils.py (checked 2026-12-04).
      // Do not expose those errors or claim no matches when sources could not answer.
      const failures = record(body)?.unresponsive_engines;
      if (
        failures !== undefined &&
        (!Array.isArray(failures) ||
          !failures.every(
            (failure: unknown) =>
              Array.isArray(failure) &&
              failure.length === 2 &&
              failure.every((part: unknown) => typeof part === "string"),
          ))
      )
        return { ok: false, reason: "unavailable" };
      const partial = Array.isArray(failures) && failures.length > 0;
      return results === null || (partial && results.length === 0)
        ? { ok: false, reason: "unavailable" }
        : { ok: true, results, partial };
    } catch {
      // A refusal of the guard (time, size, type) or a body that is not JSON. The query is not logged.
      return { ok: false, reason: "unavailable" };
    }
  };
}

/** Native auxiliary category "web" is not general search (Brave images also belongs to it). */
function categoriesOf(value: unknown): SearchCategory[] {
  const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return SEARCH_CATEGORIES.filter((category) => values.includes(category === "web" ? "general" : category));
}

function languageTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (tag): tag is string =>
          typeof tag === "string" && tag.length <= 35 && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(tag),
      ),
    ),
  ]
    .sort()
    .slice(0, 1000);
}

/** Enabled engine traits plus the instance language allowlist exposed by our native config hook. */
export function createSearchCapabilities(options: {
  readonly origin: string;
  readonly fetch: Fetch;
}): SearchCapabilitiesPort {
  return async () => {
    try {
      const response = await options.fetch(new URL("/config", options.origin));
      if (response.status !== 200) return NO_SEARCH_CAPABILITIES;
      const body: unknown = await response.json();
      const config = record(body);
      const entries = config?.engines;
      if (!Array.isArray(entries)) return NO_SEARCH_CAPABILITIES;
      const permitted = new Set(languageTags(config?.search_languages));
      const engines: SearchEngine[] = [];
      const names = new Set<string>();
      for (const value of entries) {
        const engine = record(value);
        const name = text(engine?.name, 100);
        if (typeof engine?.enabled !== "boolean" || !name || !isSearchEngineSelection([name]) || names.has(name))
          continue;
        const categories = categoriesOf(engine.categories);
        if (categories.length === 0) continue;
        const language = engine.language_support === true;
        const tags = languageTags([
          ...(Array.isArray(engine.languages) ? engine.languages : []),
          ...(Array.isArray(engine.regions) ? engine.regions : []),
        ]);
        names.add(name);
        const shortcut = text(engine.shortcut, 100);
        engines.push({
          name,
          defaultEnabled: engine.enabled,
          available: engine.engine_type === undefined || engine.engine_type === "online",
          paging: engine.paging === true,
          ...(shortcut ? { shortcut } : {}),
          categories,
          languages: language ? tags.filter((tag) => permitted.has(tag)) : [],
          language,
          freshness: engine.time_range_support === true,
          safeSearch: engine.safesearch === true,
        });
        if (engines.length === MAX_SEARCH_ENGINES) break;
      }
      if (engines.length === 0) return NO_SEARCH_CAPABILITIES;
      const safeSearch = config?.safe_search;
      // A missing/invalid instance default must not silently weaken the member's selection.
      if (safeSearch !== 0 && safeSearch !== 1 && safeSearch !== 2) return NO_SEARCH_CAPABILITIES;
      const available = engines.filter((engine) => engine.available);
      return {
        categories: SEARCH_CATEGORIES.filter((category) =>
          available.some((engine) => engine.categories.includes(category)),
        ),
        media: response.headers.get("x-unset-image-proxy") === "true",
        languages: languageTags(available.flatMap((engine) => engine.languages)),
        freshness: available.some((engine) => engine.freshness) ? [...SEARCH_FRESHNESS] : ["anytime"],
        safeSearch: [0, 1, 2],
        defaultSafeSearch: safeSearch,
        engines,
      };
    } catch {
      return NO_SEARCH_CAPABILITIES;
    }
  };
}

/**
 * One shared /config answer for `maxAgeMs`: every search asks for capabilities twice (web, then API), and the
 * catalog only changes on redeploy. An empty answer (provider off or down) is not kept, so recovery shows at once.
 */
export function cacheCapabilities(
  port: SearchCapabilitiesPort,
  maxAgeMs: number,
  now: () => number = Date.now,
): SearchCapabilitiesPort {
  let cached: { at: number; answer: Promise<SearchCapabilities> } | undefined;
  return () => {
    if (cached === undefined || now() - cached.at >= maxAgeMs) {
      const entry = { at: now(), answer: port() };
      cached = entry;
      const forget = () => {
        if (cached === entry) cached = undefined;
      };
      entry.answer.then((found) => (found.categories.length === 0 ? forget() : undefined), forget);
    }
    return cached.answer;
  };
}

const RASTER_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export const SEARCH_MEDIA_TYPES: readonly string[] = RASTER_TYPES;

/** Check bytes as well as MIME: SVG/HTML and generic octet streams never reach the browser as images. */
function raster(bytes: Uint8Array, contentType: string): boolean {
  const starts = (...prefix: number[]) => prefix.every((value, index) => bytes[index] === value);
  if (contentType === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  if (contentType === "image/png") return starts(137, 80, 78, 71, 13, 10, 26, 10);
  if (contentType === "image/gif")
    return starts(71, 73, 70, 56) && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97;
  return (
    contentType === "image/webp" &&
    starts(82, 73, 70, 70) &&
    bytes[8] === 87 &&
    bytes[9] === 69 &&
    bytes[10] === 66 &&
    bytes[11] === 80
  );
}

export function createSearchMedia(options: { readonly origin: string; readonly fetch: Fetch }): SearchMediaPort {
  return async (path) => {
    const proxy = imageProxy(path);
    if (!proxy) return { ok: false, reason: "unavailable" };
    try {
      const response = await options.fetch(new URL(proxy.path, options.origin));
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (response.status !== 200 || !SEARCH_MEDIA_TYPES.includes(contentType))
        return { ok: false, reason: "unavailable" };
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_MEDIA_BYTES || !raster(bytes, contentType)) return { ok: false, reason: "unavailable" };
      return { ok: true, bytes, contentType };
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}
