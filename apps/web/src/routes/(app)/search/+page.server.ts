// Route loading owns request identity; no second browser fetch is needed.
import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { effectiveSearchSources } from "#lib/search-sources.ts";
import { messageOf } from "#lib/errors/index.ts";
import { isSearchCategory, MAX_SEARCH_SOURCES, NEUTRAL_SEARCH_FILTERS, searchParams } from "#lib/search.ts";
import type { SearchCategory, SearchCapabilities } from "#lib/search.ts";
import {
  categoryOf,
  pageOf,
  queryOf,
  filtersOf,
  maySearch,
  searchCapabilities,
  searchPreferences,
  searchPreferencesMessage,
  searchWeb,
} from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";
import type { Preferences } from "#lib/server/accounts/index.ts";

// These are SearXNG-signed /image paths validated by API, not arbitrary fetch URLs. While a page renders, resolve()
// answers relative to the request ("./search/media"), and a picture is shown from an absolute path only (media-path.ts).
const mediaPath = (path: string, page: URL) =>
  `${new URL(resolve("/(app)/search/media"), page).pathname}?${new URLSearchParams({ path })}`;

export const load = (async ({ url, locals, cookies }) => {
  const query = queryOf(url) ?? "";
  const page = pageOf(url);
  let category = categoryOf(url);
  const state = {
    query,
    searchReady: false,
    page,
    category,
    unavailableCategory: false,
    partial: false,
    searchCategories: [] as SearchCategory[],
    mediaAvailable: false,
    filters: { ...NEUTRAL_SEARCH_FILTERS },
    filterCapabilities: null as SearchCapabilities | null,
    filterError: null as string | null,
    defaultEngines: [] as string[],
    savedFilters: { ...NEUTRAL_SEARCH_FILTERS },
    /** Pictures from the sites that host them: the member's choice, and whether this page shows them. */
    pictures: { choice: "never" as Preferences["externalContent"], shown: false },
  };
  if (locals.member === undefined) return { ...state, results: null, error: null };
  const [preferences, capabilities] = await Promise.all([
    searchPreferences(locals.member, locals.deadline, cookies),
    searchCapabilities(locals.member, locals.deadline, cookies),
  ]);
  if (!preferences.ok)
    return {
      ...state,
      results: null,
      error: searchPreferencesMessage(preferences.code),
    };
  const effectiveUrl = new URL(url);
  const saved = preferences.preferences;
  for (const [name, value] of Object.entries({
    category: saved.searchCategory,
    language: saved.searchLanguage,
    freshness: saved.searchFreshness,
    safeSearch: String(saved.searchSafeSearch),
  })) {
    if (!effectiveUrl.searchParams.has(name)) effectiveUrl.searchParams.set(name, value);
  }
  category = categoryOf(effectiveUrl);
  if (!capabilities.ok) return { ...state, results: null, error: messageOf(capabilities.code) };
  // A member may have saved more for a category than one search asks: the first ones then, which Filters shows chosen.
  const defaultEngines = effectiveSearchSources(capabilities, saved)
    .filter((name) =>
      capabilities.engines.some(
        (engine) => engine.name === name && isSearchCategory(category) && engine.categories.includes(category),
      ),
    )
    .slice(0, MAX_SEARCH_SOURCES);
  if (!effectiveUrl.searchParams.has("engines")) {
    if (defaultEngines.length === 0) effectiveUrl.searchParams.append("engines", "");
    else for (const name of defaultEngines) effectiveUrl.searchParams.append("engines", name);
  }
  const available = {
    ...state,
    category,
    searchCategories: capabilities.categories,
    mediaAvailable: capabilities.media,
    filterCapabilities: capabilities,
    defaultEngines,
    savedFilters: {
      language: saved.searchLanguage,
      freshness: saved.searchFreshness,
      safeSearch: saved.searchSafeSearch,
    },
  };
  if (capabilities.categories.length === 0)
    return { ...available, results: null, error: messageOf("search.unavailable") };
  if (!isSearchCategory(category) || !capabilities.categories.includes(category)) {
    return {
      ...available,
      filters: filtersOf(effectiveUrl, capabilities).filters,
      unavailableCategory: true,
      results: null,
      error: null,
    };
  }
  const parsed = filtersOf(effectiveUrl, capabilities, category);
  if (!parsed.ok)
    return { ...available, filters: parsed.filters, filterError: parsed.message, results: null, error: null };
  const filtered = { ...available, searchReady: true, filters: parsed.filters };
  if (query === "") return { ...filtered, results: null, error: null };
  if (["category", "page", "language", "freshness", "safeSearch"].some((name) => !url.searchParams.has(name))) {
    redirect(307, `${resolve("/(app)/search")}?${searchParams(query, category, page, parsed.filters)}`);
  }
  if (!(await maySearch(locals.member, query, parsed.filters)))
    return { ...filtered, results: null, error: messageOf("http.rate_limited") };
  const found = await searchWeb(locals.member, locals.deadline, cookies, query, page, category, parsed.filters);
  if (!found.ok) return { ...filtered, results: null, error: messageOf(found.code) };
  // Pictures load only through SearXNG's image proxy, relayed on this origin, so the sites that host them never see
  // the member.
  const results = found.results.map(({ thumbnailProxy, previewProxy, ...result }, index) => {
    const relayed = (path: string | undefined) =>
      capabilities.media && path !== undefined ? mediaPath(path, url) : undefined;
    const thumbnail = relayed(thumbnailProxy);
    const preview = relayed(previewProxy);
    return {
      ...result,
      id: `${index}:${result.url}:${result.imageUrl ?? ""}`,
      ...(thumbnail === undefined ? {} : { thumbnailPath: thumbnail }),
      ...(preview === undefined ? {} : { previewPath: preview }),
    };
  });
  return {
    ...filtered,
    results,
    partial: found.partial,
    error: null,
  };
}) satisfies PageServerLoad;
