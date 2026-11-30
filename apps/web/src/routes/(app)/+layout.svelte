<!--
  The app shell: every page in the (app) group renders into its content area (SvelteKit route groups,
  https://svelte.dev/docs/kit/advanced-routing#Advanced-layouts, kit 3.2.0). Ported from the old app's core shell
  ("Clean tabs", Alex 2026-11-18; Undefined6799/unset@e3645cf interfaces/web/src/routes/+layout.svelte), with the
  theme picker, the privacy notice banner and the footer left for their own changes.

  Two bars (Alex, 2026-11-26): the top bar sits outside the content area and stays at the top while the page scrolls
  (`position: sticky`); the tab row is the first thing in the content area and scrolls away with it. What the bars
  offer comes from the layout load (#lib/shell/nav.ts): a visitor gets the menu, the wordmark, search and Sign in; a
  member also gets Create, Messages, Notifications and their account menu.

  The shell's pages run SvelteKit's client (./+layout.ts) for the search palette. The rest still needs no script: links,
  a plain form for Sign out, and native popovers for the menus, which open from their button, close on Escape or a
  click outside, and give focus back to their button (https://html.spec.whatwg.org/multipage/popover.html). Styling
  is brand's tokens through the shadcn-svelte classes.
-->
<script lang="ts">
  import TabRow from "#lib/components/shell/tab-row.svelte";
  import TopBar from "#lib/components/shell/top-bar.svelte";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import type { LayoutProps } from "./$types";

  let { data, children }: LayoutProps = $props();
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >{T.skip}</a
>

<div class="flex min-h-svh flex-col">
  <TopBar shell={data.shell} ownActor={data.ownActor} bell={data.bell} />
  <main id="main" tabindex="-1" class="flex w-full flex-1 flex-col">
    <TabRow tabs={data.shell.tabs} />
    <div class="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{@render children()}</div>
  </main>
</div>
