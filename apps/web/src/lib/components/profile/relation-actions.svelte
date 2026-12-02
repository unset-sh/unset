<!--
  A visitor's follow and friendship with the member whose page this is (flow 5): one primary action to ask to follow,
  a "Requested" badge with a way to withdraw while the member has not answered, and the friendship as a quieter
  second action. Plain forms: each posts to the page and the page shows the new state, with or without script.
-->
<script lang="ts">
  import { enhance } from "$app/forms";
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";

  type Relation = "none" | "pending" | "accepted";
  let {
    did,
    name,
    follow,
    friend,
    error,
  }: { did: string; name: string; follow: Relation; friend: Relation; error?: string | undefined } = $props();
</script>

<div class="flex flex-wrap items-center gap-2">
  <form method="POST" action="?/follow" use:enhance class="contents">
    <input type="hidden" name="did" value={did} />
    {#if follow === "none"}
      <input type="hidden" name="ask" value="1" />
      <Button type="submit" size="sm">Request to follow</Button>
    {:else if follow === "pending"}
      <Badge variant="secondary">Requested</Badge>
      <Button type="submit" variant="ghost" size="sm" aria-label="Cancel your request to follow {name}"
        >Cancel request</Button
      >
    {:else}
      <Button type="submit" variant="outline" size="sm" aria-label="Unfollow {name}">Following</Button>
    {/if}
  </form>
  <form method="POST" action="?/friend" use:enhance class="contents">
    <input type="hidden" name="did" value={did} />
    {#if friend === "none"}
      <input type="hidden" name="ask" value="1" />
      <Button type="submit" variant="ghost" size="sm">Add friend</Button>
    {:else if friend === "pending"}
      <Button type="submit" variant="ghost" size="sm" aria-label="Cancel your friend request to {name}"
        >Friend request sent · Cancel</Button
      >
    {:else}
      <Button type="submit" variant="ghost" size="sm" aria-label="End your friendship with {name}">Friends</Button>
    {/if}
  </form>
  {#if error}
    <p role="status" class="text-destructive w-full text-sm">{error}</p>
  {/if}
</div>
