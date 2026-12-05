<!--
  The app shell around a page: the skip link, the top bar and the tab row, then the page in the content area. The
  (app) layout and the error page both draw it, so the navigation is the same wherever a visitor or a member lands.
-->
<script lang="ts">
  import { page } from "$app/state";
  import type { ComponentProps, Snippet } from "svelte";
  import ContextMenu from "#lib/components/shell/context-menu.svelte";
  import TabRow from "#lib/components/shell/tab-row.svelte";
  import TopBar from "#lib/components/shell/top-bar.svelte";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";

  let {
    shell,
    ownActor = null,
    ownAvatar,
    bell,
    chatUnread = null,
    chatSetup = null,
    children,
  }: ComponentProps<typeof TopBar> & { children: Snippet } = $props();
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >{T.skip}</a
>

<ContextMenu>
  <div class="flex min-h-svh flex-col">
    <TopBar {shell} {ownActor} {ownAvatar} {bell} {chatUnread} {chatSetup} />
    <main id="main" tabindex="-1" class="flex w-full flex-1 flex-col">
      <TabRow tabs={shell.tabs} />
      <div
        class={[
          "mx-auto w-full flex-1 px-4 py-8",
          page.route.id === "/(app)/search" && page.data.category === "images" ? "max-w-7xl" : "max-w-5xl",
        ]}
      >
        {@render children()}
      </div>
    </main>
  </div>
</ContextMenu>
