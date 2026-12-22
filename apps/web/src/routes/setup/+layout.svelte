<!--
  The setup pages: one task and one main action each, outside the app shell so nothing else competes. The wordmark
  goes home and Setup goes back to the roadmap. Drawn phone-first; from `md` up the column sits in a bordered panel.
-->
<script lang="ts">
  import SkipLink from "#lib/shell/skip-link.svelte";
  import Logo from "#lib/components/logo.svelte";
  import { resolve } from "$app/paths";
  import { SHELL_TEXT as T } from "#lib/shell/nav.ts";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();
</script>

<SkipLink />
<div class="mx-auto flex min-h-svh w-full max-w-xl flex-col px-6 py-6 md:justify-center md:py-12">
  <header class="flex items-center justify-between pb-6">
    <a
      href={resolve("/(app)/home")}
      class="inline-flex min-h-11 min-w-11 items-center justify-center sm:justify-start"
      aria-label={T.homeLabel}><Logo /></a
    >
    <a href={resolve("/setup")} class="inline-flex min-h-12 items-center px-2 text-sm font-medium text-foreground"
      >Setup</a
    >
  </header>
  <main id="main" tabindex="-1" class="flex flex-1 flex-col md:flex-none md:rounded-xl md:border md:bg-card md:p-10">
    {@render children()}
  </main>
</div>
