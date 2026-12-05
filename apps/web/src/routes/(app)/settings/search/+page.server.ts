import { fail } from "@sveltejs/kit";
import { AppError, ERROR_CODES } from "#lib/errors/index.ts";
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

export const actions: Actions = {
  save: async ({ request, locals, cookies }) => {
    const member = memberOf(locals);
    const form = await request.formData();
    const values = {
      category: single(form, "category") ?? "",
      language: single(form, "language") ?? "",
      freshness: single(form, "freshness") ?? "",
      safeSearch: single(form, "safeSearch") ?? "",
    };
    const capabilities = await searchCapabilities(member, locals.deadline, cookies);
    if (!capabilities.ok || capabilities.categories.length === 0)
      return fail(503, { values, error: "Search options could not be loaded. Your edits are kept; try again." });
    if (!isSearchCategory(values.category) || !capabilities.categories.includes(values.category))
      return fail(400, { values, error: "Choose an available category." });
    const url = new URL("https://unset.invalid");
    url.search = new URLSearchParams(values).toString();
    const parsed = filtersOf(url, capabilities, values.category);
    if (!parsed.ok) return fail(400, { values, error: parsed.message });
    try {
      const saved = await services().accounts.setPreferences(
        member.token,
        {
          searchCategory: values.category,
          searchLanguage: parsed.filters.language,
          searchFreshness: parsed.filters.freshness,
          searchSafeSearch: parsed.filters.safeSearch,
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
    };
    try {
      const saved = await services().accounts.setPreferences(
        member.token,
        { searchCategory: "web", searchLanguage: "default", searchFreshness: "anytime", searchSafeSearch: 1 },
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
