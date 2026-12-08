<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import ShellFrame from "#lib/components/shell/shell-frame.svelte";
  import { shellFor } from "#lib/shell/nav.ts";
  import { messageForString } from "#lib/errors/index.ts";

  // The error's message is a catalog code (hooks.server.ts handleError); show its text, never the code alone.
  const text = $derived(messageForString(page.error?.message ?? ""));
  const ownActor = $derived(page.data.ownActor ?? null);
</script>

<svelte:head>
  <title>{text} · Unset</title>
</svelte:head>

<ShellFrame shell={page.data.shell ?? shellFor(ownActor !== null)} {ownActor} bell={page.data.bell ?? null}>
  <div class="flex flex-col items-center gap-3 py-16 text-center">
    <h1 class="text-2xl font-semibold">{text}</h1>
    <p class="text-sm text-muted-foreground">
      Error {page.status}{#if page.error?.reqId}
        · Request <code>{page.error.reqId}</code>{/if}
    </p>
    <p class="flex gap-4">
      {#if page.status >= 500}
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the page just requested, again -->
        <a href={page.url.href}>Try again</a>
      {/if}
      <a href={resolve("/")}>Go to the home page</a>
      {#if ownActor === null}<a href={resolve("/login")}>Sign in</a>{/if}
    </p>
  </div>
</ShellFrame>
