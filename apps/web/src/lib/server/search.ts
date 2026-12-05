// Web search (routes/(app)/search) and people search (routes/(app)/explore) for a member: the query as the API takes
// it, and its results or the catalog code that says why not. The query is never logged; the gate's log line names the route, not the URL.
import { isSearchFreshness, type SearchCategory, type SearchFilters, type SearchCapabilities } from "#lib/search.ts";
import type { Cookies } from "@sveltejs/kit";
import { redirect } from "@sveltejs/kit";
import { AppError, type ErrorCode, messageOf, withErrorParam } from "#lib/errors/index.ts";
import type { Refusal } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { dropCookie } from "#lib/server/sign-in/cookies.ts";
import type { Member } from "#lib/server/sign-in/session.ts";

/** The API's longest query, in characters. */
const MAX_QUERY = 256;

/** `?q=` trimmed, or null when it is missing, empty or longer than the API takes. */
export function queryOf(url: URL): string | null {
  const query = url.searchParams.get("q")?.trim() ?? "";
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

/** The people `query` finds, or the latest profile edits for null; a session that is gone signs the member out. */
export const searchPeople = (member: Member, deadline: AbortSignal, cookies: Cookies, query: string | null) =>
  searched(cookies, "people.unavailable", () => services().accounts.searchPeople(member.token, deadline, query));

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
  if (found.sessionEnded) {
    dropCookie(cookies, "session");
    redirect(303, withErrorParam("/login", found.code));
  }
  return { ok: false, code: found.code };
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
  const freshness = url.searchParams.get("freshness") ?? "anytime";
  if (isSearchFreshness(freshness) && capabilities.freshness.includes(freshness)) {
    filters.freshness = freshness;
    if (
      category !== undefined &&
      freshness !== "anytime" &&
      !capabilities.engines.some((engine) => engine.categories.includes(category) && engine.freshness)
    )
      message ??= "Date filters are unavailable in this category. Choose Anytime to search these sources.";
  } else message ??= "This date filter is unavailable. Choose Anytime or clear filters.";
  const safeSearch = url.searchParams.get("safeSearch") ?? String(capabilities.defaultSafeSearch);
  if (/^[012]$/.test(safeSearch) && capabilities.safeSearch.some((value) => String(value) === safeSearch))
    filters.safeSearch = safeSearch === "0" ? 0 : safeSearch === "1" ? 1 : 2;
  else message ??= "This SafeSearch option is unavailable. Choose Off, Moderate or Strict.";
  return message === undefined ? { ok: true, filters } : { ok: false, filters, message };
}
