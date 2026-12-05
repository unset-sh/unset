// Route loading owns request identity; no second browser fetch is needed.
import { resolve } from "$app/paths";
import { messageOf } from "#lib/errors/index.ts";
import { isSearchCategory } from "#lib/search.ts";
import type { SearchCategory } from "#lib/search.ts";
import { categoryOf, pageOf, queryOf, searchCapabilities, searchWeb } from "#lib/server/search.ts";
import type { PageServerLoad } from "./$types";

// These are SearXNG-signed /image paths validated by API, not arbitrary fetch URLs.
const mediaPath = (path: string) => `${resolve("/(app)/search/media")}?${new URLSearchParams({ path })}`;

export const load: PageServerLoad = async ({ url, locals, cookies }) => {
  const query = queryOf(url) ?? "";
  const page = pageOf(url);
  const category = categoryOf(url);
  const state = {
    query,
    page,
    category,
    unavailableCategory: false,
    partial: false,
    searchCategories: [] as SearchCategory[],
    mediaAvailable: false,
  };
  if (locals.member === undefined) return { ...state, results: null, error: null };
  const capabilities = await searchCapabilities(locals.member, locals.deadline, cookies);
  if (!capabilities.ok) return { ...state, results: null, error: messageOf(capabilities.code) };
  const available = { ...state, searchCategories: capabilities.categories, mediaAvailable: capabilities.media };
  if (capabilities.categories.length === 0)
    return { ...available, results: null, error: messageOf("search.unavailable") };
  if (!isSearchCategory(category) || !capabilities.categories.includes(category)) {
    return { ...available, unavailableCategory: true, results: null, error: null };
  }
  if (query === "") return { ...available, results: null, error: null };
  const found = await searchWeb(locals.member, locals.deadline, cookies, query, page, category);
  if (!found.ok) return { ...available, results: null, error: messageOf(found.code) };
  return {
    ...available,
    results: found.results.map(({ thumbnailProxy, previewProxy, ...result }, index) => ({
      ...result,
      id: `${index}:${result.url}:${result.imageUrl ?? ""}`,
      ...(!capabilities.media || thumbnailProxy === undefined ? {} : { thumbnailPath: mediaPath(thumbnailProxy) }),
      ...(!capabilities.media || previewProxy === undefined ? {} : { previewPath: mediaPath(previewProxy) }),
    })),
    partial: found.partial,
    error: null,
  };
};
