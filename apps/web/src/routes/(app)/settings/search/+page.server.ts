import { fail } from "@sveltejs/kit";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
import { searchSourceOverrides } from "#lib/search-sources.ts";
import { isSearchCategory } from "#lib/search.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import { filtersOf, searchCapabilities, searchPreferences, searchPreferencesMessage } from "#lib/server/search.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const preferences = await searchPreferences(member, locals.deadline, cookies);
  if (!preferences.ok)
    return { preferences: null, capabilities: null, error: searchPreferencesMessage(preferences.code) };
  const capabilities = await searchCapabilities(member, locals.deadline, cookies);
  if (!capabilities.ok || capabilities.categories.length === 0)
    return {
      preferences: preferences.preferences,
      capabilities: null,
      error: "Search options could not be loaded. Try again.",
    };
  return { preferences: preferences.preferences, capabilities, error: null };
};

const SEARCH_PICTURES = new Set(["never", "click", "always"]);

export const actions: Actions = {
  /** Whether results load pictures the proxy cannot serve from the sites that host them; unchanged sends nothing. */
  pictures: async ({ request, locals, cookies }) => {
    const form = await request.formData();
    const chosen = single(form, "searchPictures") ?? "";
    if (!SEARCH_PICTURES.has(chosen)) return fail(400, { picturesError: "Choose when pictures load." });
    if (single(form, "searchPicturesWas") === chosen) return { picturesSaved: true };
    try {
      const saved = await services().accounts.setPreferences(
        memberOf(locals).token,
        { searchPictures: chosen as "never" | "click" | "always" },
        locals.deadline,
      );
      if (!saved.ok)
        return fail(ERROR_CODES[saved.code].status, {
          picturesError: searchPreferencesMessage(refusalCode(saved, cookies), "saved"),
        });
      return { picturesSaved: true };
    } catch (cause) {
      if (!(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
      return fail(503, { picturesError: "Your picture setting could not be saved. Try again." });
    }
  },
  save: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const values = {
      category: single(form, "category") ?? "",
      language: single(form, "language") ?? "",
      freshness: single(form, "freshness") ?? "",
      safeSearch: single(form, "safeSearch") ?? "",
      enabledSources: form.getAll("enabledSources").filter((value): value is string => typeof value === "string"),
      removeUnavailable: form.getAll("removeUnavailable").filter((value): value is string => typeof value === "string"),
    };
    const capabilities = await searchCapabilities(member, locals.deadline, cookies);
    if (!capabilities.ok || capabilities.categories.length === 0)
      return fail(503, { values, error: "Search options could not be loaded. Your edits are kept; try again." });
    if (!isSearchCategory(values.category) || !capabilities.categories.includes(values.category))
      return fail(400, { values, error: "Choose an available category." });
    const previous = await searchPreferences(member, locals.deadline, cookies);
    if (!previous.ok) return fail(503, { values, error: searchPreferencesMessage(previous.code) });
    const unavailable = [
      ...previous.preferences.searchEnabledEngines,
      ...previous.preferences.searchDisabledEngines,
    ].filter((name) => !capabilities.engines.some((engine) => engine.name === name && engine.available));
    if (
      single(form, "sourcesPresent") !== "1" ||
      values.enabledSources.length > 500 ||
      values.removeUnavailable.length > 1000 ||
      new Set(values.removeUnavailable).size !== values.removeUnavailable.length ||
      values.removeUnavailable.length !== form.getAll("removeUnavailable").length ||
      values.enabledSources.length !== form.getAll("enabledSources").length ||
      new Set(values.enabledSources).size !== values.enabledSources.length ||
      values.enabledSources.some(
        (name) => !capabilities.engines.some((engine) => engine.name === name && engine.available),
      ) ||
      values.removeUnavailable.some((name) => !unavailable.includes(name))
    )
      return fail(400, {
        values,
        error: "Choose sources from the current catalog. Reload settings if the catalog has changed.",
      });
    const sourceOverrides = searchSourceOverrides(
      capabilities,
      values.enabledSources,
      previous.preferences,
      values.removeUnavailable,
    );
    const url = new URL("https://unset.invalid");
    url.search = new URLSearchParams({
      category: values.category,
      language: values.language,
      freshness: values.freshness,
      safeSearch: values.safeSearch,
    }).toString();
    const selectedForCategory = values.enabledSources.filter((name) =>
      capabilities.engines.some(
        (engine) =>
          engine.name === name &&
          engine.available &&
          engine.categories.some((category) => category === values.category),
      ),
    );
    for (const name of selectedForCategory) url.searchParams.append("engines", name);
    // Keeping a category intentionally off is valid; its next search has a recoverable no-sources state.
    const parsed = filtersOf(url, capabilities, selectedForCategory.length ? values.category : undefined);
    if (!parsed.ok) return fail(400, { values, error: parsed.message });
    try {
      const saved = await services().accounts.setPreferences(
        member.token,
        {
          searchCategory: values.category,
          searchLanguage: parsed.filters.language,
          searchFreshness: parsed.filters.freshness,
          searchSafeSearch: parsed.filters.safeSearch,
          ...sourceOverrides,
        },
        locals.deadline,
      );
      if (!saved.ok)
        return fail(ERROR_CODES[saved.code].status, {
          values,
          error: searchPreferencesMessage(refusalCode(saved, cookies), "saved"),
        });
      return { saved: true };
    } catch (cause) {
      if (!(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
      return fail(503, { values, error: "Your search settings could not be saved. Your edits are kept; try again." });
    }
  },
  restore: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const values = {
      category: single(form, "category") ?? "",
      language: single(form, "language") ?? "",
      freshness: single(form, "freshness") ?? "",
      safeSearch: single(form, "safeSearch") ?? "",
      enabledSources: form.getAll("enabledSources").filter((value): value is string => typeof value === "string"),
      removeUnavailable: form.getAll("removeUnavailable").filter((value): value is string => typeof value === "string"),
    };
    try {
      const saved = await services().accounts.setPreferences(
        member.token,
        {
          searchCategory: "web",
          searchLanguage: "default",
          searchFreshness: "anytime",
          searchSafeSearch: 1,
          searchEnabledEngines: [],
          searchDisabledEngines: [],
        },
        locals.deadline,
      );
      if (!saved.ok)
        return fail(ERROR_CODES[saved.code].status, {
          values,
          error: searchPreferencesMessage(refusalCode(saved, cookies), "restored"),
        });
      return { restored: true };
    } catch (cause) {
      if (!(cause instanceof AppError) || cause.code !== "service.unavailable") throw cause;
      return fail(503, {
        values,
        error: "Your search defaults could not be restored. Your edits are kept; try again.",
      });
    }
  },
};
