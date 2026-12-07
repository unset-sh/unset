<!--
  A visitor's follow and friendship with the member whose page this is, as icon buttons (Alex, 2026-12-03). Anyone may
  follow anyone: Follow is made at once, and Following undoes it. A friendship is asked for: Add friend sends the
  request, the clock withdraws it while it waits, and Friends ends it after a confirmation. Plain forms: each posts to the page and the
  page shows the new state, with or without script; each button's name and tooltip say what it does.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import * as AlertDialog from "@unset-sh/ui/components/ui/alert-dialog/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import IconButton from "#lib/components/icon-button.svelte";
  import { keepFocus } from "#lib/components/keep-focus.ts";

  type Relation = "none" | "pending" | "accepted";
  let { did, name, follow, friend }: { did: string; name: string; follow: Relation; friend: Relation } = $props();
  let ending = $state(false);
</script>

<form method="POST" action="?/follow" use:enhance={keepFocus} class="contents">
  <input type="hidden" name="did" value={did} />
  {#if follow === "none"}
    <input type="hidden" name="ask" value="1" />
    <IconButton type="submit" icon="tabler:user-star" label="Follow {name}" variant="ghost" />
  {:else}
    <!-- A follow still pending from an earlier version reads the same: unfollowing withdraws it. -->
    <IconButton type="submit" icon="tabler:user-check" label="Following {name}. Unfollow" variant="secondary" />
  {/if}
</form>
<form method="POST" action="?/friend" use:enhance={keepFocus} class="contents">
  <input type="hidden" name="did" value={did} />
  {#if friend === "none"}
    <input type="hidden" name="ask" value="1" />
    <IconButton type="submit" icon="tabler:users-plus" label="Add {name} as a friend" variant="ghost" />
  {:else if friend === "pending"}
    <IconButton type="submit" icon="tabler:clock" label="Friend request sent. Cancel it" variant="ghost" />
  {/if}
</form>
{#if friend === "accepted"}
  <IconButton
    type="button"
    icon="tabler:users-check"
    label="Friends with {name}. End the friendship"
    variant="secondary"
    onclick={() => (ending = true)}
  />
  <AlertDialog.Root bind:open={ending}>
    <AlertDialog.Content>
      <form
        method="POST"
        action="?/friend"
        use:enhance={() =>
          async ({ update }) => ((ending = false), await update())}
      >
        <input type="hidden" name="did" value={did} />
        <AlertDialog.Header>
          <AlertDialog.Title>End your friendship with {name}?</AlertDialog.Title>
          <AlertDialog.Description>
            You stop seeing what each of you shares with friends. Following stays as it is. They get a notification, and
            either of you can ask again later.
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer class="mt-4">
          <AlertDialog.Cancel type="button">Cancel</AlertDialog.Cancel>
          <Button type="submit" variant="destructive">End friendship</Button>
        </AlertDialog.Footer>
      </form>
    </AlertDialog.Content>
  </AlertDialog.Root>
{/if}
