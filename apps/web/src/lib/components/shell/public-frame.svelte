<!--
  The frame of a page for visitors outside the app shell (a public profile, an error page): the unset mark linking to
  the home page, Sign in, the page's own content, and a footer. The mark comes from `@unset-sh/brand`, the light or
  the dark drawing by the page's theme (the `dark` variant follows data-theme, system included, in app.css).
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import markLight from "@unset-sh/brand/logo/unset-mark-onyx.svg";
  import markDark from "@unset-sh/brand/logo/unset-mark-platinum.svg";
  import { resolve } from "$app/paths";
  import { Button } from "#lib/components/ui/button/index.js";

  let { children }: { children: Snippet } = $props();
</script>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >Skip to content</a
>
<div class="flex min-h-svh flex-col">
  <header class="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-4">
    <a href={resolve("/")} aria-label="unset.sh home" class="flex items-center">
      <img class="h-6 w-auto dark:hidden" src={markLight} width="828" height="220" alt="" />
      <img class="hidden h-6 w-auto dark:block" src={markDark} width="828" height="220" alt="" />
    </a>
    <Button href={resolve("/login")} variant="outline" size="sm">Sign in</Button>
  </header>
  <main id="main" tabindex="-1" class="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-6">
    {@render children()}
  </main>
  <footer class="mx-auto w-full max-w-5xl px-4 py-6 text-sm text-muted-foreground">
    <a href={resolve("/")}>About unset</a>
  </footer>
</div>
