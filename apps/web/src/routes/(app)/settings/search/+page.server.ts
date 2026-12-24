import { only } from "#lib/server/only.ts";
import { fail } from "@sveltejs/kit";
import { ERROR_CODES, isUnanswered, messageOf } from "#lib/errors/index.ts";
import { searchSourceOverrides } from "#lib/search-sources.ts";
import { isSearchCategory } from "#lib/search.ts";
import type { Preferences } from "#lib/server/accounts/index.ts";
import { services } from "#lib/server/compose.ts";
import { memberOf, refusalCode } from "#lib/server/route.ts";
import { filtersOf, searchCapabilities, searchPreferences, searchPreferencesMessage } from "#lib/server/search.ts";
import { single } from "#lib/server/sign-in/sign-in.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, cookies }) => {
  const member = memberOf(locals);
  const preferences = await searchPreferences(member, locals.deadline, cookies);
  if (!preferences.ok) return { preferences: null, capabilities: null };
  const saved = only(
    preferences.preferences,
    "searchCategory",
    "searchLanguage",
    "searchFreshness",
    "searchSafeSearch",
    "searchEnabledEngines",
    "searchDisabledEngines",
  );
  const capabilities = await searchCapabilities(member, locals.deadline, cookies);
  if (!capabilities.ok || capabilities.categories.length === 0) return { preferences: saved, capabilities: null };
  return { preferences: saved, capabilities };
};

type SearchPreferences = Pick<
  Preferences,
  | "searchCategory"
  | "searchLanguage"
  | "searchFreshness"
  | "searchSafeSearch"
  | "searchEnabledEngines"
  | "searchDisabledEngines"
>;

/** The defaults the page showed, from its hidden fields; null when one is missing. The API checks each value. */
function shownIn(form: FormData): SearchPreferences | null {
  const [category, language, freshness, safeSearch] = ["category", "language", "freshness", "safeSearch"].map((name) =>
    single(form, `${name}Was`),
  );
  if (!category || !language || !freshness || !safeSearch) return null;
  const names = (field: string) => form.getAll(field).filter((value): value is string => typeof value === "string");
  return {
    searchCategory: category as SearchPreferences["searchCategory"],
    searchLanguage: language,
    searchFreshness: freshness as SearchPreferences["searchFreshness"],
    searchSafeSearch: Number(safeSearch) as SearchPreferences["searchSafeSearch"],
    searchEnabledEngines: names("enabledEnginesWas"),
    searchDisabledEngines: names("disabledEnginesWas"),
  };
}

const sameNames = (one: unknown, other: unknown) =>
  JSON.stringify(Array.isArray(one) ? one.toSorted() : one) ===
  JSON.stringify(Array.isArray(other) ? other.toSorted() : other);

/** Only what differs from what the page showed, and what it showed for that. */
function changedFrom(shown: SearchPreferences, asked: SearchPreferences) {
  const keys = (Object.keys(asked) as (keyof SearchPreferences)[]).filter((key) => !sameNames(asked[key], shown[key]));
  return keys.length === 0 ? null : { ...only(asked, ...keys), was: only(shown, ...keys) };
}

const STALE_PAGE = "Your search settings could not be read. Reload settings and try again.";

export const actions = {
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
    const shown = shownIn(form);
    if (shown === null) return fail(400, { values, error: STALE_PAGE });
    const unavailable = [...shown.searchEnabledEngines, ...shown.searchDisabledEngines].filter(
      (name) => !capabilities.engines.some((engine) => engine.name === name && engine.available),
    );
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
    const sourceOverrides = searchSourceOverrides(capabilities, values.enabledSources, shown, values.removeUnavailable);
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
    const edit = changedFrom(shown, {
      searchCategory: values.category,
      searchLanguage: parsed.filters.language,
      searchFreshness: parsed.filters.freshness,
      searchSafeSearch: parsed.filters.safeSearch,
      ...sourceOverrides,
    });
    if (edit === null) return { saved: true };
    try {
      const saved = await services().accounts.setPreferences(member.token, edit, locals.deadline);
      if (!saved.ok)
        return fail(ERROR_CODES[saved.code].status, {
          values,
          error: searchPreferencesMessage(refusalCode(saved, cookies), "saved"),
        });
      return { saved: true };
    } catch (cause) {
      if (!isUnanswered(cause)) throw cause;
      if (cause.code === "http.outcome_unknown") return fail(503, { values, error: messageOf(cause.code) });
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
    const was = shownIn(form);
    if (was === null) return fail(400, { values, error: STALE_PAGE });
    try {
      const saved = await services().accounts.setPreferences(
        member.token,
        {
          reset: [
            "searchCategory",
            "searchLanguage",
            "searchFreshness",
            "searchSafeSearch",
            "searchEnabledEngines",
            "searchDisabledEngines",
          ],
          was,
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
      if (!isUnanswered(cause)) throw cause;
      if (cause.code === "http.outcome_unknown") return fail(503, { values, error: messageOf(cause.code) });
      return fail(503, {
        values,
        error: "Your search defaults could not be restored. Your edits are kept; try again.",
      });
    }
  },
} satisfies Actions;
