<script lang="ts">
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { staticRoute } from "#lib/static-route.ts";
  import { SETTINGS_GROUPS, SETTINGS_PAGES } from "#lib/shell/settings.ts";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();
  const current = $derived(
    SETTINGS_PAGES.find((item) => page.route.id === item.route || page.route.id?.startsWith(`${item.route}/`)),
  );
  const nested = $derived(current !== undefined && page.route.id !== current.route);
</script>

<!-- A page within a settings page names itself. -->
<svelte:head>
  {#if page.route.id === "/(app)/settings"}
    <title>Settings · unset</title>
  {:else if current && !nested}
    <title>{current.label} · unset</title>
  {/if}
</svelte:head>

<div
  class="mx-auto grid w-full max-w-6xl items-start gap-8 md:grid-cols-[calc(var(--spacing)*56)_minmax(0,1fr)] md:gap-10 lg:gap-16"
>
  <nav aria-label="Settings" class="hidden min-w-0 md:block">
    <a
      href="#settings-content"
      class="sr-only focus:not-sr-only focus:mb-2 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:px-3"
      >Skip to {current?.label ?? "settings"}</a
    >
    <a
      href={resolve("/(app)/settings")}
      class="mb-8 inline-flex min-h-10 items-center font-heading text-xl font-semibold">Settings</a
    >
    <div class="flex flex-col gap-7">
      {#each SETTINGS_GROUPS as group (group.label)}
        <div class="flex flex-col gap-2">
          <p class="px-3 text-xs font-medium text-muted-foreground">{group.label}</p>
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            {#each group.pages as item (item.route)}
              <li>
                <a
                  href={resolve(...staticRoute(item.route))}
                  aria-current={current?.route === item.route ? "page" : undefined}
                  data-role="nav-link"
                  class="flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
                >
                  <Icon name={item.icon} size={20} />{item.label}
                </a>
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </div>
  </nav>
  <div id="settings-content" tabindex="-1" class="flex min-w-0 flex-col gap-8 outline-none">
    {#if current}
      <a
        href={resolve("/(app)/settings")}
        class="inline-flex min-h-11 w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground md:hidden"
      >
        <Icon name="tabler:arrow-left" size={20} />All settings
      </a>
      {#if !nested}
        <header class="flex flex-col gap-2">
          <h1 class="font-heading text-2xl font-semibold tracking-tight">{current.label}</h1>
          <p class="max-w-prose text-sm leading-relaxed text-muted-foreground">{current.description}</p>
        </header>
      {/if}
    {/if}
    <div class="flex min-w-0 flex-col gap-6">{@render children()}</div>
  </div>
</div>
