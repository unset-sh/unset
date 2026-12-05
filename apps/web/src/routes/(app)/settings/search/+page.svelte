<script lang="ts">
  import { resolve } from "$app/paths";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import * as Field from "@unset-sh/ui/components/ui/field/index.js";
  import * as NativeSelect from "@unset-sh/ui/components/ui/native-select/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { SEARCH_CATEGORIES, SEARCH_FRESHNESS, SEARCH_SAFE_SEARCH, searchLanguageLabel } from "#lib/search.ts";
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
          }
        : null,
  );
  const capabilities = $derived(data.capabilities ?? { categories: [], languages: [], freshness: [], safeSearch: [] });
  const focus: Attachment<HTMLElement> = (node) => node.focus();
</script>

<svelte:head><title>Search settings · Unset</title></svelte:head>
<Card.Root>
  <Card.Header>
    <Card.Title><h1>Search</h1></Card.Title>
    <Card.Description
      >Personal defaults for new searches. Filters in a search URL take precedence. These settings are private; your
      searches are not stored here.</Card.Description
    >
  </Card.Header>
  <Card.Content class="grid gap-4">
    {#if error}<Alert.Root variant="destructive" tabindex={-1} {@attach form ? focus : undefined}
        ><Alert.Description>{error}</Alert.Description></Alert.Root
      >{/if}
    {#if values}
      <form method="POST" action="?/save" class="grid gap-5">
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
        </Field.Group>
        <div class="flex flex-wrap gap-2">
          <Button type="submit">Save</Button><Button type="submit" formaction="?/restore" variant="outline"
            >Restore defaults</Button
          >
        </div>
        <p class="text-sm text-muted-foreground">
          Restore defaults saves Web, the instance language, Anytime and Moderate SafeSearch. Temporary search filters
          do not change these settings.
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
