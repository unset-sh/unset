<script lang="ts">
  import { beforeNavigate, afterNavigate } from "$app/navigation";
  import { navigating } from "$app/state";
  import { resolve } from "$app/paths";
  import { untrack } from "svelte";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import {
    NEUTRAL_SEARCH_FILTERS,
    SEARCH_FRESHNESS,
    SEARCH_SAFE_SEARCH,
    searchLanguageLabel,
    searchParams,
    type SearchFilters,
    type SearchCapabilities,
    type SearchCategory,
  } from "#lib/search.ts";

  let {
    query,
    category,
    filters,
    capabilities,
  }: { query: string; category: SearchCategory; filters: SearchFilters; capabilities: SearchCapabilities } = $props();
  let draft = $state(untrack(() => ({ ...filters })));
  let editedWhilePending = false;
  const engines = $derived(capabilities.engines.filter((engine) => engine.categories.includes(category)));
  const supportsFreshness = $derived(engines.some((engine) => engine.freshness));
  const noLanguage = $derived(engines.filter((engine) => !engine.language).map((engine) => engine.name));
  const noSafeSearch = $derived(engines.filter((engine) => !engine.safeSearch).map((engine) => engine.name));
  const active = $derived(
    filters.language !== "default" || filters.freshness !== "anytime" || filters.safeSearch !== 1,
  );
  const params = (patch: Partial<SearchFilters>) => searchParams(query, category, 1, { ...filters, ...patch });
  beforeNavigate(() => {
    editedWhilePending = false;
  });
  afterNavigate(() => {
    if (!editedWhilePending) draft = { ...filters };
  });
</script>

<div class="mt-4 flex max-w-[800px] flex-col gap-3">
  <details class="rounded-md border">
    <summary class="cursor-pointer px-4 py-3 text-sm font-medium">Filters</summary>
    <form
      method="GET"
      action={resolve("/(app)/search")}
      class="flex flex-col gap-4 border-t p-4"
      data-sveltekit-reset="false"
      oninput={() => {
        if (navigating.to !== null) editedWhilePending = true;
      }}
    >
      <input type="hidden" name="q" value={query} />
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="page" value="1" />
      <Field.Group class="grid gap-4 sm:grid-cols-3">
        <Field.Field>
          <Field.Label for="search-language">Language</Field.Label>
          <NativeSelect.Root
            id="search-language"
            name="language"
            bind:value={draft.language}
            class="w-full"
            aria-describedby="search-language-support"
          >
            <NativeSelect.Option value="default">Default</NativeSelect.Option>
            {#each capabilities.languages as language (language)}<NativeSelect.Option value={language}
                >{searchLanguageLabel(language)}</NativeSelect.Option
              >{/each}
          </NativeSelect.Root>
          <Field.Description id="search-language-support"
            >{noLanguage.length
              ? `Not supported by ${noLanguage.join(", ")}.`
              : "Available languages depend on the search sources."}</Field.Description
          >
        </Field.Field>
        <Field.Field>
          <Field.Label for="search-freshness">Date</Field.Label>
          <NativeSelect.Root
            id="search-freshness"
            name="freshness"
            bind:value={draft.freshness}
            class="w-full"
            aria-describedby="search-date-support"
          >
            {#each capabilities.freshness as freshness (freshness)}<NativeSelect.Option
                value={freshness}
                disabled={freshness !== "anytime" && !supportsFreshness}
                >{SEARCH_FRESHNESS[freshness]}</NativeSelect.Option
              >{/each}
          </NativeSelect.Root>
          <Field.Description id="search-date-support"
            >{supportsFreshness
              ? "Date filters use only sources that support them."
              : "Date filters are unavailable in this category."}</Field.Description
          >
        </Field.Field>
        <Field.Field>
          <Field.Label for="search-safe-search">SafeSearch</Field.Label>
          <NativeSelect.Root
            id="search-safe-search"
            name="safeSearch"
            bind:value={draft.safeSearch}
            class="w-full"
            aria-describedby="search-safe-support"
          >
            {#each capabilities.safeSearch as safeSearch (safeSearch)}<NativeSelect.Option value={safeSearch}
                >{SEARCH_SAFE_SEARCH[safeSearch]}</NativeSelect.Option
              >{/each}
          </NativeSelect.Root>
          <Field.Description id="search-safe-support"
            >{noSafeSearch.length
              ? `Not supported by ${noSafeSearch.join(", ")}.`
              : "Applied by the search sources."}</Field.Description
          >
        </Field.Field>
      </Field.Group>
      <div class="flex flex-wrap gap-2">
        <Button type="submit">Apply filters</Button><Button
          href={resolve(`/(app)/search?${searchParams(query, category, 1, NEUTRAL_SEARCH_FILTERS)}`)}
          variant="ghost">Clear filters</Button
        >
      </div>
    </form>
  </details>
  <a href={resolve("/(app)/settings/search")} class="self-end text-sm underline underline-offset-4">Search settings</a>
  {#if active}
    <div class="flex flex-wrap items-center gap-2" aria-label="Active search filters">
      <span class="text-sm text-muted-foreground">Active filters:</span>
      {#if filters.language !== "default"}<Badge
          href={resolve(`/(app)/search?${params({ language: "default" })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label={`Remove language filter: ${searchLanguageLabel(filters.language)}`}
          >{searchLanguageLabel(filters.language)}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      {#if filters.freshness !== "anytime"}<Badge
          href={resolve(`/(app)/search?${params({ freshness: "anytime" })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label={`Remove date filter: ${SEARCH_FRESHNESS[filters.freshness]}`}
          >{SEARCH_FRESHNESS[filters.freshness]}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      {#if filters.safeSearch !== 1}<Badge
          href={resolve(`/(app)/search?${params({ safeSearch: 1 })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label="Reset SafeSearch to Moderate"
          >SafeSearch: {SEARCH_SAFE_SEARCH[filters.safeSearch]}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      <Button
        href={resolve(`/(app)/search?${searchParams(query, category, 1, NEUTRAL_SEARCH_FILTERS)}`)}
        variant="ghost"
        size="sm">Clear filters</Button
      >
    </div>
  {/if}
</div>
