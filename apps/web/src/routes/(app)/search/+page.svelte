<script lang="ts" module>
  // A page's policy is fixed when its document loads, so pictures from their sites show only in a document that
  // admitted them; a search reached by in-app navigation from a page that did not reloads once.
  const pictureDocument = { admits: false };
</script>

<script lang="ts">
  import { beforeNavigate, afterNavigate, invalidateAll } from "$app/navigation";
  import { navigating } from "$app/state";
  import { browser } from "$app/env";
  import { resolve } from "$app/paths";
  import { untrack } from "svelte";
  import { SHOW_PICTURES } from "#lib/components/search/media-path.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import {
    isSearchCategory,
    SEARCH_CATEGORIES,
    NEUTRAL_SEARCH_FILTERS,
    searchParams,
    searchFilterSummary,
    type SearchFilters,
  } from "#lib/search.ts";
  import SearchFiltersPanel from "#lib/components/search/search-filters.svelte";
  import ImageResults from "#lib/components/search/image-results.svelte";
  import WebResult from "#lib/components/search/web-result.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as InputGroup from "@unset-sh/ui/components/ui/input-group/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  let draft = $state(untrack(() => data.query));
  let input = $state<HTMLInputElement | null>(null);
  let editedWhilePending = false;
  let retrying = $state(false);
  let resultsHeading = $state<HTMLHeadingElement | null>(null);
  let initiatingControl: Element | null = null;
  let previewReset = $state(0);
  const categoryLabel = $derived(isSearchCategory(data.category) ? SEARCH_CATEGORIES[data.category] : "Search");
  const searchLabel = $derived(
    data.category === "web" || !isSearchCategory(data.category)
      ? "Search the web"
      : `Search ${categoryLabel.toLowerCase()}`,
  );
  const shownPicture = (result: NonNullable<PageProps["data"]["results"]>[number]) =>
    Boolean(result.thumbnailPath || result.previewPath || result.thumbnailRemote || result.previewRemote);
  const picturesOffered = $derived(
    data.pictures.choice === "click" &&
      !data.pictures.shown &&
      (data.results ?? []).some((result) => (result.imageUrl || result.thumbnailUrl) && !shownPicture(result)),
  );
  const mediaUnavailable = $derived(
    data.results !== null &&
      data.results.length > 0 &&
      data.category === "images" &&
      !picturesOffered &&
      (data.results.some((result) => result.imageUrl || result.thumbnailUrl) || !data.mediaAvailable) &&
      !data.results.some(shownPicture),
  );
  let previous = $state.raw(
    untrack(() =>
      data.results === null
        ? null
        : { query: data.query, page: data.page, category: data.category, filters: data.filters, results: data.results },
    ),
  );
  function rememberResults() {
    if (data.results !== null)
      previous = {
        query: data.query,
        page: data.page,
        category: data.category,
        filters: data.filters,
        results: data.results,
      };
  }
  const pending = $derived(navigating.to?.route.id === "/(app)/search" || retrying);
  const href = (page: number, category = data.category, filters: SearchFilters = data.filters) =>
    `${resolve("/(app)/search")}?${searchParams(data.query, category, page, filters)}`;
  beforeNavigate(() => {
    previewReset += 1;
    rememberResults();
    editedWhilePending = false;
    initiatingControl = document.activeElement;
  });
  afterNavigate(({ type }) => {
    if (type === "enter") pictureDocument.admits = data.pictures.choice !== "never";
    else if (!pictureDocument.admits && data.results?.some((result) => result.thumbnailRemote || result.previewRemote))
      location.reload();
    rememberResults();
    if (!editedWhilePending) draft = data.query;
    if (
      type !== "enter" &&
      type !== "popstate" &&
      !editedWhilePending &&
      (document.activeElement === initiatingControl || document.activeElement === document.body)
    )
      resultsHeading?.focus({ preventScroll: true });
  });
  async function retry() {
    retrying = true;
    previewReset += 1;
    try {
      await invalidateAll();
      rememberResults();
    } finally {
      retrying = false;
    }
  }
</script>

{#snippet resultList(results: NonNullable<PageProps["data"]["results"]>, category: string)}
  {#if category === "images"}
    {#key previewReset}<ImageResults {results} />{/key}
  {:else}
    <ol
      class="m-0 flex list-none flex-col gap-7 p-0"
      aria-label={`${isSearchCategory(category) ? SEARCH_CATEGORIES[category] : "Web"} results`}
    >
      {#each results as result, index (result.id)}<li>
          <WebResult {result} showThumbnail={category === "videos" || index < 3} />
        </li>{/each}
    </ol>
  {/if}
{/snippet}

<svelte:head><title>{data.query ? `${data.query} · ${categoryLabel} search` : "Search"} · Unset</title></svelte:head>

<section
  class={["mx-auto w-full md:pt-4", data.category !== "images" && "max-w-[800px]"]}
  aria-labelledby="search-heading"
  data-sveltekit-reset="false"
  oninput={() => {
    if (pending) editedWhilePending = true;
  }}
>
  <h1
    id="search-heading"
    bind:this={resultsHeading}
    tabindex="-1"
    class={data.category === "images" ? "mb-4 text-2xl font-semibold" : "sr-only"}
  >
    Search results
  </h1>
  <form
    method="GET"
    action={resolve("/(app)/search")}
    role="search"
    class="flex max-w-[800px] items-center gap-2"
    data-sveltekit-reset="false"
  >
    <fieldset disabled={!data.searchReady} class="contents">
      <label for="search-query" class="sr-only">{searchLabel}</label>
      <input type="hidden" name="page" value="1" />
      <!-- A new query starts from saved defaults. Without script, query submissions always do so. -->
      {#if browser && draft.trim() === data.query}
        <input type="hidden" name="category" value={isSearchCategory(data.category) ? data.category : "web"} />
        <input type="hidden" name="language" value={data.filters.language} />
        <input type="hidden" name="freshness" value={data.filters.freshness} />
        <input type="hidden" name="safeSearch" value={data.filters.safeSearch} />
        {#each data.filters.engines ?? [] as engine (engine)}<input
            type="hidden"
            name="engines"
            value={engine}
          />{/each}
      {/if}
      <InputGroup.Root class="min-h-12 min-w-0 flex-1">
        <InputGroup.Addon><Icon name="search" /></InputGroup.Addon>
        <InputGroup.Input
          id="search-query"
          type="search"
          name="q"
          bind:value={draft}
          bind:ref={input}
          oninput={() => {
            if (pending) editedWhilePending = true;
          }}
          maxlength={256}
          autocomplete="off"
          placeholder={searchLabel}
        />
        {#if draft}<InputGroup.Addon align="inline-end"
            ><InputGroup.Button
              type="button"
              size="icon-sm"
              aria-label="Clear search"
              onclick={() => {
                draft = "";
                if (pending) editedWhilePending = true;
                input?.focus();
              }}><Icon name="tabler:x" /></InputGroup.Button
            ></InputGroup.Addon
          >{/if}
      </InputGroup.Root>
      <IconButton type="submit" icon="search" label={searchLabel} size="icon" class="min-h-12 min-w-12" />
    </fieldset>
  </form>

  {#if data.filterCapabilities && isSearchCategory(data.category)}
    <SearchFiltersPanel
      query={data.query}
      queryDraft={draft}
      category={data.category}
      filters={data.filters}
      capabilities={data.filterCapabilities}
      defaultEngines={data.defaultEngines}
      savedFilters={data.savedFilters}
    />
  {/if}

  <p role="status" class="mt-2 mb-6 min-h-5 text-sm text-muted-foreground">
    {#if pending}{data.results === null ? "Searching…" : "Updating results…"}{#if data.results !== null && data.query}
        Showing previous {categoryLabel.toLowerCase()} results for “{data.query}”, page {data.page}. {searchFilterSummary(
          data.filters,
        )}.{/if}
    {:else if data.results && data.results.length > 0}{categoryLabel} results for “{data.query}” · Page {data.page} · {searchFilterSummary(
        data.filters,
      )}{/if}
  </p>

  <div aria-busy={pending}>
    {#if data.unavailableCategory}
      <Empty.Root
        ><Empty.Header
          ><Empty.Title>This category isn’t available.</Empty.Title><Empty.Description
            >Choose Web to search the available sources.</Empty.Description
          ></Empty.Header
        ><Empty.Content><Button href={href(1, "web")} variant="outline">Search Web</Button></Empty.Content></Empty.Root
      >
    {:else if data.error !== null || data.filterError !== null}
      <Alert.Root variant="destructive"
        ><Alert.Title>{data.filterError ? "Check search filters" : "Search is unavailable right now."}</Alert.Title
        ><Alert.Description
          >{data.filterError ?? data.error}{#if data.filterError}<Button
              href={href(1, data.category, NEUTRAL_SEARCH_FILTERS)}
              variant="outline">Clear filters</Button
            >{:else}<Button variant="outline" onclick={retry} disabled={pending}>Retry</Button>{/if}</Alert.Description
        ></Alert.Root
      >
      {#if previous && previous.results.length > 0}
        <p class="mt-6 mb-4 text-sm text-muted-foreground">
          Previous {previous.category} results for “{previous.query}”, page {previous.page}. {searchFilterSummary(
            previous.filters,
          )}.
        </p>
        {@render resultList(previous.results, previous.category)}
      {/if}
    {:else if data.results !== null}
      {#if picturesOffered}
        <Alert.Root class="mb-6"
          ><Alert.Title>Pictures are hidden</Alert.Title><Alert.Description
            >Showing them loads each picture from the site that hosts it, which sees your address. <Button
              href={`${href(data.page)}&${SHOW_PICTURES}=show`}
              variant="outline"
              size="sm">Show pictures</Button
            ></Alert.Description
          ></Alert.Root
        >
      {/if}
      {#if mediaUnavailable}
        <Alert.Root class="mb-6"
          ><Alert.Description
            >Image previews are unavailable. You can still open the source pages or original images.</Alert.Description
          ></Alert.Root
        >
      {/if}
      {#if data.partial}<Alert.Root class="mb-6"
          ><Alert.Description
            >Some sources couldn’t respond. <Button variant="outline" size="sm" onclick={retry} disabled={pending}
              >Retry</Button
            ></Alert.Description
          ></Alert.Root
        >{/if}
      {#if data.results.length === 0}
        <Empty.Root
          ><Empty.Header
            ><Empty.Title
              >{data.page > 1 ? "No more results on this page." : `No results for “${data.query}”.`}</Empty.Title
            ><Empty.Description
              >Try a different phrase{data.page > 1 ? " or return to the first page" : ""}.</Empty.Description
            ></Empty.Header
          >{#if data.page > 1}<Empty.Content><Button href={href(1)} variant="outline">First page</Button></Empty.Content
            >{/if}
          {#if data.filters.language !== "default" || data.filters.freshness !== "anytime" || data.filters.safeSearch !== 1 || data.filters.engines?.length}
            <Empty.Content
              ><Button href={href(1, data.category, NEUTRAL_SEARCH_FILTERS)} variant="outline"
                >Clear filters and search again</Button
              ></Empty.Content
            >
          {/if}
        </Empty.Root>
      {:else}
        {@render resultList(data.results, data.category)}
      {/if}
      {#if data.page > 1 || (data.results.length > 0 && data.page < 100)}
        <nav aria-label="Search result pages" class="mt-8 flex flex-wrap items-center gap-3">
          {#if data.page > 1}<Button href={href(data.page - 1)} variant="outline">Previous page</Button>{/if}
          <span class="text-sm text-muted-foreground">Page {data.page}</span>
          {#if data.results.length > 0 && data.page < 100}<Button href={href(data.page + 1)} variant="outline"
              >Next page</Button
            >{/if}
        </nav>
      {/if}
    {:else}
      <Empty.Root
        ><Empty.Header
          ><Empty.Title>Search the web</Empty.Title><Empty.Description
            >Enter a phrase to find pages across the available search engines.</Empty.Description
          ></Empty.Header
        ></Empty.Root
      >
    {/if}
  </div>
</section>
