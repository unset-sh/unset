/** Labels and renderers supported by the web app; the API decides which are enabled. */
export const SEARCH_CATEGORIES = {
  web: "Web",
  images: "Images",
  videos: "Videos",
  news: "News",
} as const;
export type SearchCategory = keyof typeof SEARCH_CATEGORIES;
export const isSearchCategory = (value: string): value is SearchCategory => Object.hasOwn(SEARCH_CATEGORIES, value);

export const SEARCH_FRESHNESS = {
  anytime: "Anytime",
  day: "Past day",
  month: "Past month",
  year: "Past year",
} as const;
export type SearchFreshness = keyof typeof SEARCH_FRESHNESS;
export const isSearchFreshness = (value: string): value is SearchFreshness => Object.hasOwn(SEARCH_FRESHNESS, value);
export const SEARCH_SAFE_SEARCH = ["Off", "Moderate", "Strict"] as const;
export type SearchSafeSearch = 0 | 1 | 2;
export type SearchFilters = { language: string; freshness: SearchFreshness; safeSearch: SearchSafeSearch };
export const NEUTRAL_SEARCH_FILTERS: SearchFilters = { language: "default", freshness: "anytime", safeSearch: 1 };
export type SearchCapabilities = {
  categories: SearchCategory[];
  media: boolean;
  languages: string[];
  freshness: SearchFreshness[];
  safeSearch: SearchSafeSearch[];
  defaultSafeSearch: SearchSafeSearch;
  engines: {
    name: string;
    categories: SearchCategory[];
    languages: string[];
    language: boolean;
    freshness: boolean;
    safeSearch: boolean;
  }[];
};

/** Explicit neutral values are intentional: clearing a temporary filter must override future saved defaults. */
export function searchParams(query: string, category: string, page: number, filters: SearchFilters): URLSearchParams {
  return new URLSearchParams({
    q: query,
    category,
    page: String(page),
    language: filters.language,
    freshness: filters.freshness,
    safeSearch: String(filters.safeSearch),
  });
}

export function searchLanguageLabel(language: string): string {
  if (language === "default") return "Default language";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

export function searchFilterSummary(filters: SearchFilters): string {
  return `${searchLanguageLabel(filters.language)} · ${SEARCH_FRESHNESS[filters.freshness]} · ${SEARCH_SAFE_SEARCH[filters.safeSearch]} SafeSearch`;
}
