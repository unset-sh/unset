<!--
  A visitor's follow and friendship with the member whose page this is, as icon buttons (Alex, 2026-12-03). Anyone may
  follow anyone: Follow is made at once, and Following undoes it. A friendship is asked for: Add friend sends the
  request, the clock withdraws it while it waits, and Friends ends it. Plain forms: each posts to the page and the
  page shows the new state, with or without script; each button's name and tooltip say what it does.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import IconButton from "#lib/components/icon-button.svelte";
  import { keepFocus } from "#lib/components/keep-focus.ts";

  type Relation = "none" | "pending" | "accepted";
  let {
    did,
    name,
    follow,
    friend,
    error,
  }: { did: string; name: string; follow: Relation; friend: Relation; error?: string | undefined } = $props();
</script>

<form method="POST" action="?/follow" use:enhance={keepFocus} class="contents">
  <input type="hidden" name="did" value={did} />
  {#if follow === "none"}
    <input type="hidden" name="ask" value="1" />
    <IconButton type="submit" icon="tabler:user-plus" label="Follow {name}" variant="default" />
  {:else}
    <!-- A follow still pending from an earlier version reads the same: unfollowing withdraws it. -->
    <IconButton type="submit" icon="tabler:user-check" label="Following {name}. Unfollow" variant="secondary" />
  {/if}
</form>
<form method="POST" action="?/friend" use:enhance={keepFocus} class="contents">
  <input type="hidden" name="did" value={did} />
  {#if friend === "none"}
    <input type="hidden" name="ask" value="1" />
    <IconButton type="submit" icon="tabler:heart" label="Ask {name} to be friends" variant="ghost" />
  {:else if friend === "pending"}
    <IconButton type="submit" icon="tabler:clock" label="Friend request sent. Cancel it" variant="ghost" />
  {:else}
    <IconButton type="submit" icon="tabler:users" label="Friends with {name}. End the friendship" variant="secondary" />
  {/if}
</form>
{#if error}
  <p role="status" class="text-destructive w-full text-sm">{error}</p>
{/if}
