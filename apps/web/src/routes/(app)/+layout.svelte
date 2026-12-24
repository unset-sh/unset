<!--
  The app shell: every page in the (app) group renders into its content area (SvelteKit route groups,
  https://svelte.dev/docs/kit/advanced-routing#Advanced-layouts, kit 3.2.0), with the
  theme picker, the privacy notice banner and the footer left for their own changes.

  Two bars: the top bar sits outside the content area and stays at the top while the page scrolls
  (`position: sticky`); the tab row is the first thing in the content area and scrolls away with it. What the bars
  offer comes from the layout load (#lib/shell/nav.ts): a visitor gets the menu, the wordmark, search and Sign in; a
  member also gets Create, Messages, Notifications and their account menu.

  The shell's pages run SvelteKit's client (./+layout.ts) for the search palette. The rest still needs no script: links,
  a plain form for Sign out, and native popovers for the menus, which open from their button, close on Escape or a
  click outside, and give focus back to their button (https://html.spec.whatwg.org/multipage/popover.html). Styling
  is brand's tokens through the shadcn-svelte classes.
-->
<script lang="ts">
  import { afterNavigate, invalidate } from "$app/navigation";
  import { page } from "$app/state";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import DeletionBanner from "#lib/shell/deletion-banner.svelte";
  import ShellFrame from "#lib/shell/shell-frame.svelte";
  import type { LayoutProps } from "./$types";

  let { data, children }: LayoutProps = $props();
  // The notifications page marks its list seen and hands back the bell it marked, which replaces the layout's.
  const bell = $derived((page.data as Partial<typeof data>).bell ?? data.bell);

  // A plain navigation does not read the bell again; it is read again once it is a minute old, or the tab comes back.
  const BELL_FRESH_MS = 60_000;
  let bellReadAt = Date.now();
  $effect(() => {
    void data.bell;
    bellReadAt = Date.now();
  });
  const refreshBell = (): void => {
    if (data.bell !== null && Date.now() - bellReadAt > BELL_FRESH_MS) void invalidate("app:bell");
  };
  afterNavigate(refreshBell);
  $effect(() => {
    const visible = () => document.visibilityState === "visible" && refreshBell();
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  });
</script>

<ShellFrame
  shell={data.shell}
  ownActor={data.ownActor}
  ownAvatar={"ownAvatar" in data ? data.ownAvatar : undefined}
  {bell}
  chatUnread={data.chatUnread}
  chatSetup={data.chatSetup}
>
  {#if data.deletion === "unavailable"}
    <LoadProblem title="We couldn't check whether someone asked to delete your account" class="mb-6" />
  {:else if data.deletion !== null && (data.deletion.request !== null || data.deletion.begun !== null)}
    <DeletionBanner {...data.deletion} />
  {/if}
  {@render children()}
</ShellFrame>
