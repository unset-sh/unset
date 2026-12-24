// Web search (routes/(app)/search) and people search (routes/(app)/explore) for a member: the query as the API takes
// it, and its results or the catalog code that says why not. The query is never logged; the gate's log line names the route, not the URL.
import {
  isSearchFreshness,
  MAX_SEARCH_SOURCES,
  type SearchCategory,
  type SearchFilters,
  type SearchCapabilities,
} from "#lib/search.ts";
import type { Cookies } from "@sveltejs/kit";
import { AppError, type ErrorCode, messageOf } from "#lib/errors/index.ts";
import type { PeopleOrder, Refusal } from "#lib/server/accounts/index.ts";
import type { Accounts } from "#lib/server/backend/accounts.ts";
import { services } from "#lib/server/compose.ts";
import { only } from "#lib/server/only.ts";
import { refusalCode } from "#lib/server/route.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** The API's longest query, in characters. */
const MAX_QUERY = 256;

// eslint-disable-next-line no-control-regex -- the point: control characters (NUL included) are not search words
const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** `?q=` with control characters made spaces, trimmed; null when it is missing, empty or longer than the API takes. */
export function queryOf(url: URL): string | null {
  const query = (url.searchParams.get("q") ?? "").replace(CONTROL, " ").trim();
  return query.length > 0 && query.length <= MAX_QUERY ? query : null;
}

/** The web's results for `query`; a session the API says is gone signs the member out to /login. */
export const searchWeb = (
  member: Member,
  deadline: AbortSignal,
  cookies: Cookies,
  query: string,
  page = 1,
  category: SearchCategory = "web",
  filters?: Partial<SearchFilters>,
) =>
  searched(cookies, "search.unavailable", () =>
    services().accounts.searchWeb(member.token, deadline, query, page, category, filters),
  );

/**
 * Whether the member and the site may still ask as many sources as this search does. A query with a `!` may name
 * sources itself, which SearXNG then asks instead of the chosen ones, so it counts as the most one search asks.
 */
export async function maySearch(member: Member, query: string, filters: SearchFilters): Promise<boolean> {
  const sources = query.includes("!") ? MAX_SEARCH_SOURCES : (filters.engines?.length ?? MAX_SEARCH_SOURCES);
  const { limiter } = services();
  // The member's share first, so one who is over theirs spends none of the site's.
  if (!(await limiter.consume("searchSources", { did: member.did }, sources)).ok) return false;
  return (await limiter.consume("searchSources", { ip: null }, sources)).ok;
}

/** Preference storage is shared with privacy settings, but these failures concern search defaults. */
export function searchPreferencesMessage(code: ErrorCode, action: "loaded" | "saved" | "restored" = "loaded"): string {
  if (code === "privacy.unavailable" || code === "search.unavailable")
    return `Your search settings could not be ${action}. ${action === "loaded" ? "Try again before searching." : "Your edits are kept; try again."}`;
  return messageOf(code);
}

export const searchPreferences = (member: Member, deadline: AbortSignal, cookies: Cookies) =>
  searched(cookies, "search.unavailable", () => services().accounts.preferences(member.token, deadline));

export const searchCapabilities = (member: Member, deadline: AbortSignal, cookies: Cookies) =>
  searched(cookies, "search.unavailable", () => services().accounts.searchCapabilities(member.token, deadline));

type Found = Extract<Awaited<ReturnType<Accounts["searchPeople"]>>, { ok: true }>["results"][number];
/** A person found, as the browser gets them. */
export const personOf = (person: Found) =>
  only(person, "did", "handle", "lastHandle", "displayName", "description", "avatar");

/** The people `query` finds, or the latest profile edits for null; a session that is gone signs the member out. */
/** A visitor (no member) browses as anyone may; a member's blocks and mutes are left out. */
export const searchPeople = (
  member: Member | undefined,
  deadline: AbortSignal,
  cookies: Cookies,
  query: string | null,
  page = 1,
  order: PeopleOrder = "updated",
) =>
  searched(cookies, "people.unavailable", () =>
    services().accounts.searchPeople(member?.token, deadline, query, page, order),
  );

async function searched<T extends { ok: true }>(
  cookies: Cookies,
  unavailable: ErrorCode,
  ask: () => Promise<T | Refusal>,
): Promise<T | { ok: false; code: ErrorCode }> {
  const found = await ask().catch((cause: unknown) => {
    if (cause instanceof AppError && cause.code === "service.unavailable") return null;
    throw cause;
  });
  if (found === null) return { ok: false, code: unavailable };
  if (found.ok) return found;
  return { ok: false, code: refusalCode(found, cookies) };
}

/** Invalid or oversized page numbers never reach the provider. */
export function pageOf(url: URL): number {
  const value = url.searchParams.get("page") ?? "1";
  if (!/^[1-9]\d{0,2}$/.test(value)) return 1;
  const page = Number(value);
  return page <= 100 ? page : 1;
}

export const categoryOf = (url: URL): string => url.searchParams.get("category") ?? "web";

/** Reject malformed options rather than quietly weakening a submitted SafeSearch choice. */
export function filtersOf(
  url: URL,
  capabilities: SearchCapabilities,
  category?: SearchCategory,
): { ok: true; filters: SearchFilters } | { ok: false; filters: SearchFilters; message: string } {
  const filters: SearchFilters = {
    language: "default",
    freshness: "anytime",
    safeSearch: capabilities.defaultSafeSearch,
  };
  let message: string | undefined;
  for (const name of ["language", "freshness", "safeSearch"]) {
    if (url.searchParams.getAll(name).length > 1)
      message ??= "A search filter appears more than once. Clear filters and try again.";
  }
  const language = url.searchParams.get("language") ?? "default";
  if (language === "default" || capabilities.languages.includes(language)) filters.language = language;
  else message ??= "This search language is unavailable. Choose another language or clear filters.";
  const categoryEngines = capabilities.engines.filter(
    (engine) => engine.available && (category === undefined || engine.categories.includes(category)),
  );
  // Native checkbox forms include an empty marker so choosing no sources is not mistaken for All sources.
  const requestedEngines = url.searchParams.getAll("engines");
  const selectedEngines = requestedEngines.filter((name) => name !== "");
  if (requestedEngines.length > 0) {
    filters.engines = selectedEngines.filter((name) => categoryEngines.some((engine) => engine.name === name));
    if (selectedEngines.length === 0)
      message ??= "Choose at least one search source in Filters, or update your saved source choices.";
    else if (selectedEngines.length > MAX_SEARCH_SOURCES)
      message ??= `One search can ask up to ${MAX_SEARCH_SOURCES} sources. Choose ${MAX_SEARCH_SOURCES} or fewer in Filters.`;
    else if (
      new Set(selectedEngines).size !== selectedEngines.length ||
      selectedEngines.some((name) => name.length > 100 || !categoryEngines.some((engine) => engine.name === name))
    )
      message ??=
        "A selected search source is unavailable in this category. Choose available sources or clear filters.";
  }
  const effectiveEngines =
    filters.engines === undefined
      ? categoryEngines.filter((engine) => engine.defaultEnabled)
      : categoryEngines.filter((engine) => filters.engines?.includes(engine.name));
  const freshness = url.searchParams.get("freshness") ?? "anytime";
  if (isSearchFreshness(freshness) && capabilities.freshness.includes(freshness)) {
    filters.freshness = freshness;
    if (category !== undefined && freshness !== "anytime" && !effectiveEngines.some((engine) => engine.freshness))
      message ??= "Date filters are unavailable for these sources. Choose Anytime or different sources.";
  } else message ??= "This date filter is unavailable. Choose Anytime or clear filters.";
  const safeSearch = url.searchParams.get("safeSearch") ?? String(capabilities.defaultSafeSearch);
  if (/^[012]$/.test(safeSearch) && capabilities.safeSearch.some((value) => String(value) === safeSearch))
    filters.safeSearch = safeSearch === "0" ? 0 : safeSearch === "1" ? 1 : 2;
  else message ??= "This SafeSearch option is unavailable. Choose Off, Moderate or Strict.";
  return message === undefined ? { ok: true, filters } : { ok: false, filters, message };
}
