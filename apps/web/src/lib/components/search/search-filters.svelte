<script lang="ts">
  import { beforeNavigate, afterNavigate } from "$app/navigation";
  import { navigating } from "$app/state";
  import { resolve } from "$app/paths";
  import { untrack } from "svelte";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { NativePopover } from "@unset-sh/ui/components/native-popover/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import {
    MAX_SEARCH_SOURCES,
    NEUTRAL_SEARCH_FILTERS,
    SEARCH_FRESHNESS,
    SEARCH_SAFE_SEARCH,
    searchEngineLabel,
    searchLanguageLabel,
    searchParams,
    type SearchFilters,
    type SearchCapabilities,
    type SearchCategory,
  } from "#lib/search.ts";

  let {
    query,
    queryDraft = query,
    category,
    filters,
    capabilities,
    defaultEngines = capabilities.engines
      .filter((engine) => engine.available && engine.defaultEnabled && engine.categories.includes(category))
      .map((engine) => engine.name),
    savedFilters = NEUTRAL_SEARCH_FILTERS,
  }: {
    query: string;
    queryDraft?: string;
    category: SearchCategory;
    filters: SearchFilters;
    capabilities: SearchCapabilities;
    defaultEngines?: string[];
    savedFilters?: SearchFilters;
  } = $props();
  let draft = $state(untrack(() => ({ ...filters })));
  let editedWhilePending = false;
  let panel = $state<HTMLElement | null>(null);
  const queryTooLong = $derived(queryDraft.length > 256);
  const engines = $derived(
    capabilities.engines.filter((engine) => engine.available && engine.categories.includes(category)),
  );
  let selectedSources = $state<string[]>(untrack(() => filters.engines ?? defaultEngines));
  const selectedEngines = $derived(engines.filter((engine) => selectedSources.includes(engine.name)));
  const enoughSources = $derived(selectedEngines.length >= MAX_SEARCH_SOURCES);
  const noSources = $derived(engines.length > 0 && selectedEngines.length === 0);
  const supportsFreshness = $derived(selectedEngines.some((engine) => engine.freshness));
  const noLanguage = $derived(selectedEngines.filter((engine) => !engine.language).map((engine) => engine.name));
  const noSafeSearch = $derived(selectedEngines.filter((engine) => !engine.safeSearch).map((engine) => engine.name));
  const sourceOverride = $derived(
    filters.engines !== undefined &&
      (filters.engines.length !== defaultEngines.length ||
        filters.engines.some((name) => !defaultEngines.includes(name))),
  );
  const active = $derived(
    filters.language !== savedFilters.language ||
      filters.freshness !== savedFilters.freshness ||
      filters.safeSearch !== savedFilters.safeSearch ||
      sourceOverride,
  );
  const params = (patch: Partial<SearchFilters>) => searchParams(query, category, 1, { ...filters, ...patch });
  beforeNavigate(() => {
    editedWhilePending = false;
  });
  afterNavigate(() => {
    if (!editedWhilePending) {
      draft = { ...filters };
      selectedSources = filters.engines ?? [...defaultEngines];
    }
    panel?.hidePopover();
  });
</script>

<div class="mt-4 flex max-w-[800px] flex-col gap-3">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <Button
      type="button"
      variant="outline"
      popovertarget="search-filters"
      class="search-filters-trigger min-h-11"
      aria-haspopup="dialog"
    >
      <Icon name="settings" data-icon="inline-start" />Filters{#if active}<span class="sr-only">, filters active</span
        >{/if}
    </Button>
    <a
      href={resolve("/(app)/settings/search")}
      class="inline-flex min-h-11 items-center text-sm underline underline-offset-4">Edit search defaults</a
    >
  </div>
  <NativePopover
    bind:ref={panel}
    id="search-filters"
    role="dialog"
    aria-labelledby="search-filters-title"
    aria-describedby="search-filters-description"
    class="search-filters-panel gap-0 p-5"
    onbeforetoggle={(event) => {
      if (event.newState === "open") {
        draft = { ...filters };
        selectedSources = filters.engines ?? [...defaultEngines];
      }
    }}
  >
    <div class="mb-5 flex items-start justify-between gap-3">
      <div class="flex flex-col gap-1">
        <h2 id="search-filters-title" class="text-base font-semibold">Filters for this search</h2>
        <p id="search-filters-description" class="text-sm text-muted-foreground">
          Changes here won’t change your saved defaults.
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        popovertarget="search-filters"
        popovertargetaction="hide"
        aria-label="Close search filters"><Icon name="tabler:x" /></Button
      >
    </div>
    <form
      method="GET"
      action={resolve("/(app)/search")}
      class="flex min-h-0 flex-1 flex-col gap-5"
      data-sveltekit-reset="false"
      oninput={() => {
        if (navigating.to !== null) editedWhilePending = true;
      }}
    >
      <input type="hidden" name="q" value={queryDraft} />
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="page" value="1" />
      <Field.Group class="min-h-0 gap-5 overflow-y-auto px-1 [overflow-wrap:anywhere]">
        <Field.Field>
          <Field.Label for="search-language">Language</Field.Label>
          <NativeSelect.Root
            id="search-language"
            autofocus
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
              : "Date filters are unavailable for the selected sources."}</Field.Description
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
        {#if engines.length}
          <details class="rounded-md border">
            <summary class="cursor-pointer px-3 py-3 font-medium"
              >Search sources <span class="text-sm text-muted-foreground">({selectedSources.length} selected)</span
              ></summary
            >
            <Field.Set class="border-t p-3" aria-describedby="search-sources-help">
              <Field.Legend class="sr-only">Search sources</Field.Legend>
              <Field.Description id="search-sources-help"
                >Choose up to {MAX_SEARCH_SOURCES} sources for this category. Your saved source choices are selected by default.
                Typed !engine and :language shortcuts can override these choices.</Field.Description
              >
              <input type="hidden" name="engines" value="" />
              <Field.Group class="gap-1">
                {#each engines as engine (engine.name)}
                  <Field.Field orientation="horizontal" class="min-h-11">
                    <input
                      type="checkbox"
                      id={`search-source-${encodeURIComponent(engine.name)}`}
                      name="engines"
                      value={engine.name}
                      bind:group={selectedSources}
                      disabled={enoughSources && !selectedSources.includes(engine.name)}
                    />
                    <Field.Label
                      class="min-w-0 flex-1 break-all"
                      for={`search-source-${encodeURIComponent(engine.name)}`}
                      >{searchEngineLabel(engine.name)}</Field.Label
                    >
                  </Field.Field>
                {/each}
              </Field.Group>
              {#if engines.length <= MAX_SEARCH_SOURCES}<Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onclick={() => {
                    selectedSources = engines.map((engine) => engine.name);
                  }}>Select all sources</Button
                >{/if}
            </Field.Set>
          </details>
        {/if}
      </Field.Group>
      {#if noSources}<p role="alert" class="text-sm text-destructive">Choose at least one search source.</p>{/if}
      {#if queryTooLong}<p role="alert" class="text-sm text-destructive">
          Shorten your query. Searches can contain up to 256 characters.
        </p>{/if}
      <div class="flex shrink-0 flex-wrap gap-2 border-t bg-popover pt-4">
        <Button type="submit" disabled={queryTooLong}>Apply filters</Button><Button
          href={resolve(`/(app)/search?${searchParams(query, category, 1, savedFilters)}`)}
          variant="ghost">Clear filters</Button
        >
      </div>
    </form>
  </NativePopover>
  {#if active}
    <div class="flex flex-wrap items-center gap-2" aria-label="Active search filters">
      <span class="text-sm text-muted-foreground">This search:</span>
      {#if sourceOverride && filters.engines}<Badge
          href={resolve(
            `/(app)/search?${searchParams(query, category, 1, { language: filters.language, freshness: filters.freshness, safeSearch: filters.safeSearch })}`,
          )}
          variant="outline"
          class="min-h-11 max-w-full min-w-0 gap-2 break-all whitespace-normal"
          aria-label="Use saved search sources"
          >{filters.engines.length === 1
            ? searchEngineLabel(filters.engines[0] ?? "")
            : `${filters.engines.length} sources`}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      {#if filters.language !== savedFilters.language}<Badge
          href={resolve(`/(app)/search?${params({ language: savedFilters.language })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label={`Remove language filter: ${searchLanguageLabel(filters.language)}`}
          >{searchLanguageLabel(filters.language)}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      {#if filters.freshness !== savedFilters.freshness}<Badge
          href={resolve(`/(app)/search?${params({ freshness: savedFilters.freshness })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label={`Remove date filter: ${SEARCH_FRESHNESS[filters.freshness]}`}
          >{SEARCH_FRESHNESS[filters.freshness]}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      {#if filters.safeSearch !== savedFilters.safeSearch}<Badge
          href={resolve(`/(app)/search?${params({ safeSearch: savedFilters.safeSearch })}`)}
          variant="outline"
          class="min-h-11 gap-2"
          aria-label={`Reset SafeSearch to ${SEARCH_SAFE_SEARCH[savedFilters.safeSearch]}`}
          >SafeSearch: {SEARCH_SAFE_SEARCH[filters.safeSearch]}<Icon name="tabler:x" size={16} /></Badge
        >{/if}
      <Button
        href={resolve(`/(app)/search?${searchParams(query, category, 1, savedFilters)}`)}
        variant="ghost"
        size="sm">Clear filters</Button
      >
    </div>
  {/if}
</div>

<style>
  :global(.search-filters-trigger) {
    anchor-name: --search-filters;
  }
  :global(.search-filters-panel) {
    width: min(calc(13 * var(--space-8)), calc(100vw - 2 * var(--space-4)));
    max-height: calc(100dvh - 2 * var(--space-4));
    overflow: hidden;
  }
  @supports (position-area: bottom) {
    :global(.search-filters-panel) {
      position-anchor: --search-filters;
      position-area: bottom span-right;
      position-try-fallbacks: flip-block, flip-inline;
      margin: var(--space-2) 0;
      max-height: min(calc(21 * var(--space-8)), calc(100dvh - 2 * var(--space-4)));
    }
  }
</style>
