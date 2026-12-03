<!--
  Web search results (SearXNG through the API). A plain GET form, so it works with no script; the palette opens this
  page with the query on Enter. Result links send no referrer, so a site never learns the member came from Unset.
-->
<script lang="ts">
  import IconButton from "#lib/components/icon-button.svelte";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{data.query === "" ? "Search" : `${data.query} · Search`} · Unset</title></svelte:head>

<h1 class="mb-4 text-2xl font-semibold tracking-tight">Search the web</h1>

<form method="GET" role="search" class="mb-6 flex max-w-2xl gap-2">
  <label for="search-query" class="sr-only">Search the web</label>
  <Input id="search-query" type="search" name="q" value={data.query} maxlength={256} required autocomplete="off" />
  <IconButton type="submit" icon="search" label="Search the web" size="icon" />
</form>

{#if data.error !== null}
  <Alert.Root variant="destructive"><Alert.Description>{data.error}</Alert.Description></Alert.Root>
{:else if data.results !== null}
  {#if data.results.length === 0}
    <p class="text-sm text-muted-foreground">No results.</p>
  {:else}
    <ol class="m-0 flex max-w-2xl list-none flex-col gap-5 p-0" aria-label="Results">
      {#each data.results as result, index (index)}
        <li>
          <a
            href={result.url}
            rel="external noopener noreferrer nofollow"
            referrerpolicy="no-referrer"
            class="font-medium"
          >
            {result.title}
          </a>
          <p class="mt-0.5 truncate text-xs text-muted-foreground">{result.url}</p>
          {#if result.snippet !== ""}<p class="mt-1 text-sm">{result.snippet}</p>{/if}
        </li>
      {/each}
    </ol>
  {/if}
{/if}
