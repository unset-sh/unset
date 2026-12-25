<script lang="ts">
  import { asOpened } from "#lib/shell/opened-for.ts";
  import { settingsTitle } from "#lib/shell/settings.ts";
  import { pending } from "#lib/components/pending.ts";
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { NativeCheckbox } from "@unset-sh/ui/components/native-checkbox/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { effectiveSearchSources } from "#lib/search-sources.ts";
  import {
    MAX_SEARCH_SOURCES,
    SEARCH_CATEGORIES,
    SEARCH_FRESHNESS,
    SEARCH_SAFE_SEARCH,
    searchEngineLabel,
    searchLanguageLabel,
  } from "#lib/search.ts";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form && "error" in form ? form.error : null);
  const values = $derived(
    form && "values" in form
      ? form.values
      : data.preferences
        ? {
            category: data.preferences.searchCategory,
            language: data.preferences.searchLanguage,
            freshness: data.preferences.searchFreshness,
            safeSearch: String(data.preferences.searchSafeSearch),
            enabledSources: data.capabilities ? effectiveSearchSources(data.capabilities, data.preferences) : [],
            removeUnavailable: [] as string[],
          }
        : null,
  );
  const capabilities = $derived(data.capabilities ?? { categories: [], languages: [], freshness: [], safeSearch: [] });
  let sourceQuery = $state("");
  const sought = $derived(sourceQuery.trim().toLocaleLowerCase());
  /** By the name shown, or by the search server's own. */
  const matchesSource = (name: string) =>
    [name, searchEngineLabel(name)].some((each) => each.toLocaleLowerCase().includes(sought));
  const sourceGroups = $derived(
    Object.entries(SEARCH_CATEGORIES)
      .map(([category, label]) => ({
        category,
        label,
        engines: (data.capabilities?.engines ?? []).filter((engine) => (engine.categories[0] ?? "other") === category),
      }))
      .filter((group) => group.engines.length),
  );
  const unavailable = $derived(
    [
      ...new Set([
        ...(data.preferences?.searchEnabledEngines ?? []),
        ...(data.preferences?.searchDisabledEngines ?? []),
      ]),
    ].filter((name) => !data.capabilities?.engines.some((engine) => engine.name === name && engine.available)),
  );
  const focus: Attachment<HTMLElement> = (node) => node.focus();
</script>

<svelte:head><title>{settingsTitle("/(app)/settings/search")}</title></svelte:head>
<Card.Root>
  <Card.Header>
    <Card.Title><h2>Default filters</h2></Card.Title>
    <Card.Description
      >Saved preferences for new searches. Use Filters on the search page to change just one search without changing
      these defaults. These settings are private; your searches are not stored here.</Card.Description
    >
  </Card.Header>
  <Card.Content class="grid gap-4 [overflow-wrap:anywhere]">
    {#if !values}
      <LoadProblem title="Your search settings couldn't be loaded" />
    {:else if data.capabilities === null}
      <LoadProblem title="Search options couldn't be loaded" />
    {/if}
    {#if error}<Alert.Root variant="destructive" tabindex={-1} {@attach form ? focus : undefined}
        ><Alert.Description>{error}</Alert.Description></Alert.Root
      >{/if}
    {#if values}
      <form {@attach pending} method="POST" autocomplete="off" action={asOpened("?/save")} class="grid gap-5">
        <input type="hidden" name="sourcesPresent" value="1" />
        {#if data.preferences}
          <!-- What this page shows, so a save says what it changes and stops at a choice made since. -->
          <input type="hidden" name="categoryWas" value={data.preferences.searchCategory} />
          <input type="hidden" name="languageWas" value={data.preferences.searchLanguage} />
          <input type="hidden" name="freshnessWas" value={data.preferences.searchFreshness} />
          <input type="hidden" name="safeSearchWas" value={data.preferences.searchSafeSearch} />
          {#each data.preferences.searchEnabledEngines as name (name)}
            <input type="hidden" name="enabledEnginesWas" value={name} />
          {/each}
          {#each data.preferences.searchDisabledEngines as name (name)}
            <input type="hidden" name="disabledEnginesWas" value={name} />
          {/each}
        {/if}
        <Field.Group>
          <Field.Field>
            <Field.Label for="default-category">Default category</Field.Label>
            <NativeSelect.Root id="default-category" name="category" value={values.category}>
              {#if !capabilities.categories.some((value) => value === values.category)}<NativeSelect.Option
                  value={values.category}>{values.category} (unavailable)</NativeSelect.Option
                >{/if}
              {#each capabilities.categories as category (category)}<NativeSelect.Option value={category}
                  >{SEARCH_CATEGORIES[category]}</NativeSelect.Option
                >{/each}
            </NativeSelect.Root>
          </Field.Field>
          <Field.Field>
            <Field.Label for="default-language">Default language</Field.Label>
            <NativeSelect.Root id="default-language" name="language" value={values.language}>
              <NativeSelect.Option value="default">Instance default</NativeSelect.Option>
              {#if values.language !== "default" && !capabilities.languages.some((language) => language === values.language)}<NativeSelect.Option
                  value={values.language}>{values.language} (unavailable)</NativeSelect.Option
                >{/if}
              {#each capabilities.languages as language (language)}<NativeSelect.Option value={language}
                  >{searchLanguageLabel(language)}</NativeSelect.Option
                >{/each}
            </NativeSelect.Root>
          </Field.Field>
          <Field.Field>
            <Field.Label for="default-freshness">Default freshness</Field.Label>
            <NativeSelect.Root id="default-freshness" name="freshness" value={values.freshness}>
              {#if !capabilities.freshness.some((value) => value === values.freshness)}<NativeSelect.Option
                  value={values.freshness}>{values.freshness} (unavailable)</NativeSelect.Option
                >{/if}
              {#each capabilities.freshness as freshness (freshness)}<NativeSelect.Option value={freshness}
                  >{SEARCH_FRESHNESS[freshness]}</NativeSelect.Option
                >{/each}
            </NativeSelect.Root>
            <Field.Description
              >Date filters use only sources that support them. Some categories cannot filter by date.</Field.Description
            >
          </Field.Field>
          <Field.Field>
            <Field.Label for="default-safe-search">Default SafeSearch</Field.Label>
            <NativeSelect.Root id="default-safe-search" name="safeSearch" value={values.safeSearch}>
              {#if !capabilities.safeSearch.some((value) => String(value) === values.safeSearch)}<NativeSelect.Option
                  value={values.safeSearch}
                  >{values.safeSearch === "0"
                    ? "Off"
                    : values.safeSearch === "2"
                      ? "Strict"
                      : "Moderate"}</NativeSelect.Option
                >{/if}
              {#each capabilities.safeSearch as safeSearch (safeSearch)}<NativeSelect.Option value={String(safeSearch)}
                  >{SEARCH_SAFE_SEARCH[safeSearch]}</NativeSelect.Option
                >{/each}
            </NativeSelect.Root>
            <Field.Description>Filtering depends on each search source’s support.</Field.Description>
          </Field.Field>
          <Field.Set>
            <Field.Legend>Search sources</Field.Legend>
            <Field.Description
              >Choose the sources used for new searches. One search asks up to {MAX_SEARCH_SOURCES} in its category, the first
              ones chosen here. This is the catalog loaded by this instance; sources that need missing credentials or failed
              to load are not listed. Temporary choices on the search page do not change these defaults.</Field.Description
            >
            <Field.Field
              ><Field.Label for="find-search-source">Find a source</Field.Label><Input
                id="find-search-source"
                type="search"
                bind:value={sourceQuery}
                placeholder="Search source names"
              /></Field.Field
            >
            {#if sought && !sourceGroups.some((group) => group.engines.some((engine) => matchesSource(engine.name)))}<p
                role="status"
                class="text-sm text-muted-foreground"
              >
                No sources match “{sourceQuery.trim()}”.
              </p>{/if}
            <div class="flex flex-col gap-3">
              {#each sourceGroups as group (group.category)}
                <details
                  class="rounded-md border"
                  hidden={!group.engines.some((engine) => matchesSource(engine.name))}
                  open={sought !== ""}
                >
                  <summary class="cursor-pointer px-4 py-3 font-medium"
                    >{group.label} <span class="text-sm text-muted-foreground">({group.engines.length})</span></summary
                  >
                  <Field.Group class="gap-0 border-t px-4">
                    {#each group.engines as engine (engine.name)}
                      <div hidden={!matchesSource(engine.name)}>
                        <Field.Field
                          orientation="horizontal"
                          class="border-b py-4 last:border-b-0"
                          data-disabled={!engine.available}
                        >
                          <NativeCheckbox
                            id={`default-source-${encodeURIComponent(engine.name)}`}
                            name="enabledSources"
                            value={engine.name}
                            checked={values.enabledSources.includes(engine.name)}
                            disabled={!engine.available}
                          />
                          <Field.Content class="min-w-0">
                            <Field.Label
                              class="min-w-0 max-w-full break-all"
                              for={`default-source-${encodeURIComponent(engine.name)}`}
                              >{searchEngineLabel(engine.name)}</Field.Label
                            >
                            <Field.Description
                              >{engine.available
                                ? engine.defaultEnabled
                                  ? "On by default"
                                  : "Optional · off by default"
                                : "Result type not supported in unset yet"}{engine.shortcut
                                ? ` · !${engine.shortcut}`
                                : ""}</Field.Description
                            >
                            <Field.Description
                              >Language: {engine.language ? "yes" : "no"} · Date: {engine.freshness ? "yes" : "no"} · SafeSearch:
                              {engine.safeSearch ? "yes" : "no"} · Pages: {engine.paging
                                ? "yes"
                                : "no"}</Field.Description
                            >
                          </Field.Content>
                        </Field.Field>
                      </div>
                    {/each}
                  </Field.Group>
                </details>
              {/each}
            </div>
            {#if unavailable.length}
              <Field.Set>
                <Field.Legend>Unavailable saved choices</Field.Legend>
                <Field.Description
                  >These choices are kept in case the sources return. Select a choice to remove it.</Field.Description
                >
                {#each unavailable as name (name)}
                  <Field.Field orientation="horizontal">
                    <NativeCheckbox
                      id={`remove-source-${encodeURIComponent(name)}`}
                      name="removeUnavailable"
                      value={name}
                      checked={values.removeUnavailable.includes(name)}
                    />
                    <Field.Label class="min-w-0 flex-1 break-all" for={`remove-source-${encodeURIComponent(name)}`}
                      >Remove {name} ({data.preferences?.searchDisabledEngines.includes(name)
                        ? "saved off"
                        : "saved on"})</Field.Label
                    >
                  </Field.Field>
                {/each}
              </Field.Set>
            {/if}
            <Field.Description
              >If all sources in a category are turned off, search will ask you to choose sources rather than silently
              enabling others.</Field.Description
            >
          </Field.Set>
        </Field.Group>
        <div class="flex flex-wrap gap-2">
          <Button type="submit">Save</Button><Button type="submit" formaction={asOpened("?/restore")} variant="outline"
            >Restore defaults</Button
          >
        </div>
        <p class="text-sm text-muted-foreground">
          Restore defaults goes back to Web, the instance language, Anytime, Moderate SafeSearch and the instance’s
          default source choices. Temporary search filters do not change these settings.
        </p>
      </form>
    {:else}
      <Button href={resolve("/(app)/settings/search")} variant="outline">Retry</Button>
    {/if}
    {#if form && ("saved" in form || "restored" in form)}<p role="status" tabindex="-1" {@attach focus}>
        {"restored" in form ? "Search defaults restored." : "Search settings saved."}
      </p>{/if}
  </Card.Content>
</Card.Root>
