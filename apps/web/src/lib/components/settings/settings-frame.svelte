<!--
  The settings frame ("Side list", Alex 2026-10-23; ported from the old app's settings-layout.svelte,
  Undefined6799/unset@0bb11e9 apps/web/lib/components/settings/settings-layout.svelte): the settings pages in a list on
  the left, the page beside it; on a phone the list is a row of tabs above the page. The current page is marked
  aria-current.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { Icon, type IconName } from "#lib/components/icon/index.js";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { StaticRoute } from "#lib/static-route.ts";

  type Item = Readonly<{ label: string; route: StaticRoute; icon: IconName }>;
  let { label, pages, children }: { label: string; pages: readonly Item[]; children: Snippet } = $props();
</script>

<div class="grid items-start gap-6 md:grid-cols-[13rem_minmax(0,40rem)] md:gap-10 lg:gap-16">
  <!-- min-w-0, so on a phone a row of tabs wider than the screen scrolls by itself instead of widening the page; brand's scroll cue shows a soft edge where there is more. -->
  <nav aria-label={label} class="min-w-0">
    <p class="mb-3 font-mono text-xs tracking-wide text-muted-foreground uppercase max-md:hidden">{label}</p>
    <ul
      data-scroll-cue="x"
      class="m-0 flex list-none gap-1 overflow-x-auto border-b p-0 md:flex-col md:overflow-visible md:border-b-0"
    >
      {#each pages as item (item.route)}
        <li class="m-0 shrink-0">
          <a
            href={resolve(item.route)}
            aria-current={page.route.id === item.route ? "page" : undefined}
            data-role="nav-link"
            class="-mb-px flex min-h-10 items-center gap-2.5 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=page]:border-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground pointer-coarse:min-h-11 md:mb-0 md:rounded-s-none md:rounded-e-md md:border-s-2 md:border-b-0 md:aria-[current=page]:font-semibold"
          >
            <Icon name={item.icon} size={16} />{item.label}
          </a>
        </li>
      {/each}
    </ul>
  </nav>
  <div class="grid min-w-0 gap-6">{@render children()}</div>
</div>
