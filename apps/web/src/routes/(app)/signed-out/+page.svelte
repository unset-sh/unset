<script lang="ts">
  // After signing out, or after deleting the unset.sh account (Settings › Account sends `?deleted=1`). Only this browser
  // was signed out; the account's own server keeps its session. The flag only changes the words: the deletion itself
  // happened, or did not, on the server.
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";

  const deleted = $derived(page.url.searchParams.get("deleted") === "1");
</script>

<svelte:head><title>{deleted ? "Account deleted" : "Signed out"} · Unset</title></svelte:head>

<div class="mx-auto w-full max-w-md">
  <Card.Root class="w-full" role="region" aria-labelledby="signed-out-title">
    <Card.Header>
      {#if deleted}
        <Card.Title><h1 id="signed-out-title">Your unset.sh account was deleted</h1></Card.Title>
        <Card.Description>
          unset.sh has deleted what it kept about you and can no longer reach your AT Protocol account. That account and
          its records are still on your sign-in server, where you can delete them too.
        </Card.Description>
      {:else}
        <Card.Title><h1 id="signed-out-title">You are signed out of Unset</h1></Card.Title>
        <Card.Description>
          This browser only. Your account's own server may still have you signed in: sign out there too if this is a
          shared computer.
        </Card.Description>
      {/if}
    </Card.Header>
    <Card.Footer
      ><Button href={resolve("/login")} variant="outline">{deleted ? "Sign in" : "Sign in again"}</Button></Card.Footer
    >
  </Card.Root>
</div>
