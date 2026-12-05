/** Labels and renderers supported by the web app; the API decides which are enabled. */
export const SEARCH_CATEGORIES = {
  web: "Web",
  images: "Images",
  videos: "Videos",
  news: "News",
} as const;
export type SearchCategory = keyof typeof SEARCH_CATEGORIES;
export const isSearchCategory = (value: string): value is SearchCategory => Object.hasOwn(SEARCH_CATEGORIES, value);
