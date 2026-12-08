// Route loading owns request identity; no second browser fetch is needed.
import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { effectiveSearchSources } from "#lib/search-sources.ts";
import { messageOf } from "#lib/errors/index.ts";
import { isSearchCategory, NEUTRAL_SEARCH_FILTERS, searchParams } from "#lib/search.ts";
import type { SearchCategory, SearchCapabilities } from "#lib/search.ts";
import {
  categoryOf,
  pageOf,
  queryOf,
  filtersOf,
  searchCapabilities,
  searchPreferences,
  searchPreferencesMessage,
  searchWeb,
} from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";
import type { Preferences } from "#lib/server/accounts/index.ts";
import { localSearchImage, remoteSearchImage, SHOW_PICTURES } from "#lib/components/search/media-path.ts";

// These are SearXNG-signed /image paths validated by API, not arbitrary fetch URLs.
const mediaPath = (path: string) => `${resolve("/(app)/search/media")}?${new URLSearchParams({ path })}`;

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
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
  // A page that may show pictures from their sites admits them before any are shown, so the client's own navigation
  // to the next results page, which keeps this document and its policy, can show them too.
  locals.remotePictures = saved.externalContent !== "never";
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
  const defaultEngines = effectiveSearchSources(capabilities, saved).filter((name) =>
    capabilities.engines.some(
      (engine) => engine.name === name && isSearchCategory(category) && engine.categories.includes(category),
    ),
  );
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
  const found = await searchWeb(locals.member, locals.deadline, cookies, query, page, category, parsed.filters);
  if (!found.ok) return { ...filtered, results: null, error: messageOf(found.code) };
  // A picture no proxy can serve loads from its own site only as the member chose; it never sends this page.
  const choice = saved.externalContent;
  const shown = choice === "always" || (choice === "click" && url.searchParams.get(SHOW_PICTURES) === "show");
  const remote = (address: string | undefined) => (shown ? remoteSearchImage(address) : undefined);
  // Unset's own picture proxy serves from this origin, so its pictures show whatever the member chose for other sites.
  const results = found.results.map(
    ({ thumbnailProxy, previewProxy, thumbnailPicture, previewPicture, ...result }, index) => {
      const relayed = (path: string | undefined) =>
        capabilities.media && path !== undefined ? mediaPath(path) : undefined;
      const thumbnail = localSearchImage(thumbnailPicture) ?? relayed(thumbnailProxy);
      const preview = localSearchImage(previewPicture) ?? relayed(previewProxy);
      const thumbnailRemote = thumbnail === undefined ? remote(result.thumbnailUrl) : undefined;
      const previewRemote = preview === undefined ? remote(result.imageUrl) : undefined;
      return {
        ...result,
        id: `${index}:${result.url}:${result.imageUrl ?? ""}`,
        ...(thumbnail === undefined ? {} : { thumbnailPath: thumbnail }),
        ...(preview === undefined ? {} : { previewPath: preview }),
        ...(thumbnailRemote === undefined ? {} : { thumbnailRemote }),
        ...(previewRemote === undefined ? {} : { previewRemote }),
      };
    },
  );
  return {
    ...filtered,
    pictures: { choice, shown },
    results,
    partial: found.partial,
    error: null,
  };
};
