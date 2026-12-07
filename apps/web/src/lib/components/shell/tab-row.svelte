<!--
  The app shell's tab row: the main destinations, at the top of the content area, so it scrolls away with the page.
  A destination that runs today is a link; the rest are drawn as coming soon.
-->
<script lang="ts">
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Icon, type IconName } from "@unset-sh/ui/components/icon/index.js";
  import { type Destination, SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import { resolve } from "$app/paths";
  import { staticRoute } from "#lib/static-route.ts";
  import { page } from "$app/state";
  import { SvelteURLSearchParams } from "svelte/reactivity";
  import {
    SEARCH_CATEGORIES,
    isSearchCategory,
    searchCategoryFilters,
    searchParams,
    type SearchCategory,
  } from "#lib/search.ts";
  import type { StaticRoute } from "#lib/static-route.ts";

  let { tabs }: { tabs: readonly Destination[] } = $props();

  const categoryIcons: Record<SearchCategory, IconName> = {
    web: "search",
    images: "tabler:photo",
    videos: "tabler:player-play",
    news: "tabler:news",
    map: "tabler:map",
    music: "tabler:player-play",
    it: "tabler:code",
    science: "tabler:flask",
    files: "tabler:file",
    "social media": "tabler:users",
    other: "tabler:dots",
  };

  const searchCategories = $derived.by(() => {
    const categories: unknown = page.data.searchCategories;
    return Array.isArray(categories)
      ? categories.filter(
          (category: unknown): category is SearchCategory => typeof category === "string" && isSearchCategory(category),
        )
      : [];
  });

  const categoryParams = (category: SearchCategory) => {
    if (page.data.filters && page.data.filterCapabilities) {
      const filters = searchCategoryFilters(
        page.data.filters,
        category,
        page.data.filterCapabilities,
        page.data.defaultEngines,
      );
      return searchParams(page.data.query ?? page.url.searchParams.get("q") ?? "", category, 1, filters);
    }
    const params = new SvelteURLSearchParams(page.url.search);
    params.delete("engines");
    params.set("category", category);
    params.set("page", "1");
    return params;
  };

  /** The route a link points to is the page's own. */
  const current = (route: StaticRoute) => (page.route.id === route ? "page" : undefined);

  // The current page is bold and underlined in the primary colour.
  const tab =
    "relative flex shrink-0 items-center gap-2 rounded-md px-3 text-sm whitespace-nowrap text-foreground transition-colors duration-120 hover:bg-accent motion-reduce:transition-none aria-[current=page]:font-semibold aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-2 aria-[current=page]:after:bottom-0 aria-[current=page]:after:h-0.75 aria-[current=page]:after:rounded-sm aria-[current=page]:after:bg-primary";
</script>

<!-- On a narrow screen the row scrolls sideways rather than widening the page (WCAG 1.4.10 Reflow); every link in it
     takes focus, and the browser scrolls a focused link into view. -->
<nav
  data-sveltekit-reset={page.route.id === "/(app)/search" ? "false" : undefined}
  aria-label={page.route.id === "/(app)/search" ? "Search categories" : T.mainNav}
  class="flex min-h-11.5 items-stretch gap-2 overflow-x-auto border-b bg-sidebar px-5 max-md:px-3 max-sm:gap-1 max-sm:px-2"
>
  {#if page.route.id === "/(app)/search"}
    {#each searchCategories as category (category)}
      <a
        href={resolve(`/(app)/search?${categoryParams(category)}`)}
        aria-current={(page.data.category ?? page.url.searchParams.get("category") ?? "web") === category
          ? "page"
          : undefined}
        class={tab}
        data-role="nav-link"
      >
        <Icon name={categoryIcons[category]} size={16} /><span>{SEARCH_CATEGORIES[category]}</span>
      </a>
    {/each}
  {:else}
    {#each tabs as item (item.label)}
      {#if item.route !== undefined}
        <a
          href={resolve(...staticRoute(item.route))}
          aria-current={current(item.route)}
          class={tab}
          data-role="nav-link"
        >
          <Icon name={item.icon} size={16} class="text-muted-foreground" /><span>{item.label}</span>
        </a>
      {:else}
        <!-- Muted text with no extra fading: unlike a disabled button, plain text is held to 4.5:1 (WCAG 1.4.3). A phone
           drops the Soon badge so every tab fits; the muted text and the screen-reader text still say it. -->
        <span
          class="flex shrink-0 items-center gap-2 px-3 text-sm whitespace-nowrap text-muted-foreground max-sm:px-2.5"
          ><Icon name={item.icon} size={16} /><span aria-hidden="true">{item.label}</span><Badge
            variant="outline"
            class="max-sm:hidden"
            aria-hidden="true">{T.soon}</Badge
          ><span class="sr-only">{item.label}, {T.comingSoon}</span></span
        >
      {/if}
    {/each}
  {/if}
</nav>
