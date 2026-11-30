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
  import ShellFrame from "#lib/components/shell/shell-frame.svelte";
  import type { LayoutProps } from "./$types";

  let { data, children }: LayoutProps = $props();
</script>

<ShellFrame shell={data.shell} ownActor={data.ownActor} bell={data.bell}>{@render children()}</ShellFrame>
