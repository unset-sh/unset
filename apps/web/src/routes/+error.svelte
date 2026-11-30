<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { messageForString } from "#lib/errors/index.ts";

  // The error's message is a catalog code (hooks.server.ts handleError); show its text, never the code alone.
  const text = $derived(messageForString(page.error?.message ?? ""));
</script>

<svelte:head>
  <title>{text}</title>
</svelte:head>

<a
  href="#main"
  class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
  >Skip to content</a
>
<main id="main" tabindex="-1" class="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-10">
  <h1 class="text-2xl font-semibold">{text}</h1>
  <p class="text-sm text-muted-foreground">
    Error {page.status}{#if page.error?.reqId}
      · Request <code>{page.error.reqId}</code>{/if}
  </p>
  <p><a href={resolve("/")}>Go to the home page</a></p>
</main>
