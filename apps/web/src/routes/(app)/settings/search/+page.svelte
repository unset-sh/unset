<script lang="ts">
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { effectiveSearchSources } from "#lib/search-sources.ts";
  import {
    SEARCH_CATEGORIES,
    SEARCH_FRESHNESS,
    SEARCH_SAFE_SEARCH,
    searchEngineLabel,
    searchLanguageLabel,
  } from "#lib/search.ts";
  import type { Attachment } from "svelte/attachments";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  const error = $derived(form && "error" in form ? form.error : data.error);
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
  const matchesSource = (name: string) => name.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase());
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
  const PICTURE_CHOICES = [
    { value: "never", label: "Never", description: "Results show no pictures from other sites." },
    { value: "click", label: "Click to load", description: "Each results page offers to show its pictures." },
    { value: "always", label: "Always", description: "Results show pictures as soon as they load." },
  ] as const;
  const row =
    "flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 has-checked:border-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring";
</script>

<svelte:head><title>Search settings · Unset</title></svelte:head>
<Card.Root>
  <Card.Header>
    <Card.Title><h2>Default filters</h2></Card.Title>
    <Card.Description
      >Saved preferences for new searches. Use Filters on the search page to change just one search without changing
      these defaults. These settings are private; your searches are not stored here.</Card.Description
    >
  </Card.Header>
  <Card.Content class="grid gap-4 [overflow-wrap:anywhere]">
    {#if error}<Alert.Root variant="destructive" tabindex={-1} {@attach form ? focus : undefined}
        ><Alert.Description>{error}</Alert.Description></Alert.Root
      >{/if}
    {#if values}
      <form method="POST" action="?/save" class="grid gap-5">
        <input type="hidden" name="sourcesPresent" value="1" />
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
              >Choose the sources used for new searches. This is the catalog loaded by this instance; sources that need
              missing credentials or failed to load are not listed. Temporary choices on the search page do not change
              these defaults.</Field.Description
            >
            <Field.Field
              ><Field.Label for="find-search-source">Find a source</Field.Label><Input
                id="find-search-source"
                type="search"
                bind:value={sourceQuery}
                placeholder="Search source names"
              /></Field.Field
            >
            {#if sourceQuery.trim() && !sourceGroups.some( (group) => group.engines.some( (engine) => matchesSource(engine.name) ) )}<p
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
                  open={sourceQuery.trim() !== ""}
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
                          <input
                            type="checkbox"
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
                                : "Result type not supported in Unset yet"}{engine.shortcut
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
                    <input
                      type="checkbox"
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
          <Button type="submit">Save</Button><Button type="submit" formaction="?/restore" variant="outline"
            >Restore defaults</Button
          >
        </div>
        <p class="text-sm text-muted-foreground">
          Restore defaults saves Web, the instance language, Anytime, Moderate SafeSearch and the instance’s default
          source choices. Temporary search filters do not change these settings.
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
{#if data.preferences}
  <Card.Root class="mt-6">
    <Card.Header>
      <Card.Title><h2>Pictures in results</h2></Card.Title>
      <Card.Description
        >Pictures in search results come from the sites that host them, so loading one tells that site your address and
        that you saw it.</Card.Description
      >
    </Card.Header>
    <Card.Content>
      <form method="POST" action="?/pictures" class="grid gap-6">
        <input type="hidden" name="searchPicturesWas" value={data.preferences.searchPictures} />
        <fieldset class="m-0 grid gap-3 border-0 p-0">
          <legend class="mb-3 text-sm font-medium">Load pictures from other sites</legend>
          {#each PICTURE_CHOICES as choice (choice.value)}
            <label class={row}>
              <input
                type="radio"
                name="searchPictures"
                value={choice.value}
                checked={data.preferences.searchPictures === choice.value}
                class="size-5 shrink-0 accent-foreground"
              />
              <span class="grid gap-0.5"
                ><span class="font-medium">{choice.label}</span><span class="text-sm text-muted-foreground"
                  >{choice.description}</span
                ></span
              >
            </label>
          {/each}
        </fieldset>
        {#if form && "picturesError" in form && form.picturesError}<Alert.Root
            variant="destructive"
            tabindex={-1}
            {@attach focus}><Alert.Description>{form.picturesError}</Alert.Description></Alert.Root
          >{/if}
        <div><Button type="submit">Save</Button></div>
        {#if form && "picturesSaved" in form}<p role="status" tabindex="-1" {@attach focus}>
            Picture setting saved.
          </p>{/if}
      </form>
    </Card.Content>
  </Card.Root>
{/if}
