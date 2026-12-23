<script lang="ts">
  // After signing out, or after deleting the unset account (Settings › Account sends `?deleted=1`). Only this browser
  // was signed out; the account's own server keeps its session. The flag only changes the words: the deletion itself
  // happened, or did not, on the server.
  import { onMount } from "svelte";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { tellSignedOut } from "#lib/shell/every-tab.ts";

  const deleted = $derived(page.url.searchParams.get("deleted") === "1");

  // The server has ended the session by now, so the browser's other tabs can find that out.
  onMount(tellSignedOut);
</script>

<svelte:head><title>{deleted ? "Account deleted" : "Signed out"} · unset</title></svelte:head>

<!-- Autofocus: the page a sign-out loads starts here, so its words are read and the next Tab is the way back in. -->
{#snippet heading(words: string)}
  <!-- svelte-ignore a11y_autofocus -->
  <h1 id="signed-out-title" tabindex="-1" autofocus class="outline-none">{words}</h1>
{/snippet}

<div class="mx-auto w-full max-w-md">
  <Card.Root class="w-full" role="region" aria-labelledby="signed-out-title">
    <Card.Header>
      {#if deleted}
        <Card.Title>{@render heading("Your unset account was deleted")}</Card.Title>
        <Card.Description>
          unset has deleted what it kept about you and can no longer use your account. Your main account and its records
          are still with your account provider, where you can delete them too.
        </Card.Description>
      {:else}
        <Card.Title>{@render heading("You are signed out of unset")}</Card.Title>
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
