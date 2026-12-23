<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import ShellFrame from "#lib/shell/shell-frame.svelte";
  import { shellFor } from "#lib/shell/nav.ts";

  // hooks.server.ts handleError has already turned the error's code into its catalog text.
  const text = $derived(page.error?.message ?? "");
  const ownActor = $derived(page.data.ownActor ?? null);
</script>

<svelte:head>
  <title>{text} · unset</title>
</svelte:head>

<ShellFrame shell={page.data.shell ?? shellFor(ownActor !== null)} {ownActor} bell={page.data.bell ?? null}>
  <div class="flex flex-col items-center gap-3 py-16 text-center">
    <h1 class="text-2xl font-semibold">{text}</h1>
    {#if page.error?.reqId}
      <p class="text-sm text-muted-foreground">Reference <code>{page.error.reqId}</code></p>
    {/if}
    <p class="flex gap-4">
      {#if page.status >= 500}
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the page just requested, again -->
        <a data-role="text-link" href={page.url.href}>Try again</a>
      {/if}
      <a data-role="text-link" href={resolve("/")}>Go to the home page</a>
      {#if ownActor === null}<a data-role="text-link" href={resolve("/login")}>Sign in</a>{/if}
    </p>
  </div>
</ShellFrame>
