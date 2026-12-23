/** Labels and renderers supported by the web app; the API decides which are enabled. */
export const SEARCH_CATEGORIES = {
  web: "Web",
  images: "Images",
  videos: "Videos",
  news: "News",
  map: "Maps",
  music: "Music",
  it: "Tech",
  science: "Science",
  files: "Files",
  "social media": "Social",
  other: "Other",
} as const;
export type SearchCategory = keyof typeof SEARCH_CATEGORIES;
export const isSearchCategory = (value: string): value is SearchCategory => Object.hasOwn(SEARCH_CATEGORIES, value);

export const SEARCH_FRESHNESS = {
  anytime: "Anytime",
  day: "Past day",
  week: "Past week",
  month: "Past month",
  year: "Past year",
} as const;
export type SearchFreshness = keyof typeof SEARCH_FRESHNESS;
export const isSearchFreshness = (value: string): value is SearchFreshness => Object.hasOwn(SEARCH_FRESHNESS, value);
export const SEARCH_SAFE_SEARCH = ["Off", "Moderate", "Strict"] as const;
export type SearchSafeSearch = 0 | 1 | 2;
export type SearchFilters = {
  language: string;
  freshness: SearchFreshness;
  safeSearch: SearchSafeSearch;
  engines?: string[];
};
export const NEUTRAL_SEARCH_FILTERS: SearchFilters = { language: "default", freshness: "anytime", safeSearch: 1 };
/** The most sources one search asks: as many as the largest category asks by default. The API and SearXNG hold it too. */
export const MAX_SEARCH_SOURCES = 12;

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
    defaultEnabled: boolean;
    available: boolean;
    paging: boolean;
    shortcut?: string;
  }[];
};

/** Explicit neutral values are intentional: clearing a temporary filter must override future saved defaults. */
export function searchParams(query: string, category: string, page: number, filters: SearchFilters): URLSearchParams {
  const params = new URLSearchParams({
    q: query,
    category,
    page: String(page),
    language: filters.language,
    freshness: filters.freshness,
    safeSearch: String(filters.safeSearch),
  });
  if (filters.engines?.length === 0) params.append("engines", "");
  else for (const engine of filters.engines ?? []) params.append("engines", engine);
  return params;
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

/** Engine names are category-specific. Keep compatible selections; otherwise start with all sources. */
export function searchCategoryFilters(
  filters: SearchFilters,
  category: SearchCategory,
  capabilities: SearchCapabilities,
  defaults?: readonly string[],
): SearchFilters {
  const { engines, ...rest } = filters;
  if (
    engines === undefined ||
    (defaults !== undefined && engines.length === defaults.length && engines.every((name) => defaults.includes(name)))
  )
    return rest;
  const compatible = engines.filter((name) =>
    capabilities.engines.some(
      (engine) => engine.name === name && engine.available && engine.categories.includes(category),
    ),
  );
  return compatible.length ? { ...rest, engines: compatible } : rest;
}

// shortcut: brand spellings are listed by hand for common sources; others are title-cased. Extend when a label reads wrong.
const ENGINE_WORDS: Record<string, string> = {
  duckduckgo: "DuckDuckGo",
  github: "GitHub",
  gitlab: "GitLab",
  stackoverflow: "Stack Overflow",
  askubuntu: "Ask Ubuntu",
  superuser: "Super User",
  pypi: "PyPI",
  mdn: "MDN",
  cse: "CSE",
  npm: "npm",
  youtube: "YouTube",
  wikicommons: "Wikimedia Commons",
  openstreetmap: "OpenStreetMap",
  soundcloud: "SoundCloud",
  arxiv: "arXiv",
  pubmed: "PubMed",
};

/** A SearXNG engine name ("google cse", "brave.news") as a reader-facing label ("Google CSE", "Brave News"). */
export const searchEngineLabel = (name: string): string =>
  name
    .split(/[\s._]+/)
    .filter(Boolean)
    .map((word) =>
      Object.hasOwn(ENGINE_WORDS, word.toLowerCase())
        ? ENGINE_WORDS[word.toLowerCase()]
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ") || name;
