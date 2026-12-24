<script lang="ts">
  // After signing out, or after deleting the unset account (Settings › Account sends `?deleted=1`, or
  // `?deleted=soon` while the rest is still being deleted, which unset finishes without the member; `&records=left` when unset could not delete all it was asked
  // to there). After signing out, only this browser was signed out; the account's own server keeps its session. The flag only changes the words: the deletion itself
  // happened, or did not, on the server.
  import { onMount } from "svelte";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { tellSignedOut } from "#lib/shell/every-tab.ts";

  const deleted = $derived(page.url.searchParams.get("deleted") === "1");
  const deleting = $derived(page.url.searchParams.get("deleted") === "soon");

  const recordsLeft = $derived((deleted || deleting) && page.url.searchParams.get("records") === "left");

  // The server has ended the session by now, so the browser's other tabs can find that out.
  onMount(tellSignedOut);
</script>

<svelte:head
  ><title>{deleted ? "Account deleted" : deleting ? "Deleting your account" : "Signed out"} · unset</title></svelte:head
>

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
          unset has deleted what it kept about you and can no longer use your account. Your account with your account
          provider still exists. Any records that remain there are under your control. Within 24 hours unset also gives
          up its access to the communities you joined through it.
        </Card.Description>
      {:else if deleting}
        <Card.Title>{@render heading("Your unset account is being deleted")}</Card.Title>
        <Card.Description>
          You are signed out everywhere. Part of it could not be deleted just now; unset finishes that by itself, and
          there is nothing left for you to do. You can't sign in to unset with this account until it has. Its access to
          the communities you joined through it is given up within 24 hours. Your account with your account provider
          still exists. Any records that remain there are under your control.
        </Card.Description>
      {:else}
        <Card.Title>{@render heading("You are signed out of unset")}</Card.Title>
        <Card.Description>
          This browser only. Your account's own server may still have you signed in: sign out there too if this is a
          shared computer.
        </Card.Description>
      {/if}
      {#if recordsLeft}
        <Card.Description>
          Some records had to stay with your account provider, because unset isn't allowed to delete them. Another app
          made them, or an older version of unset did. That app or your account provider may be able to delete them.
        </Card.Description>
      {/if}
    </Card.Header>
    {#if !deleting}
      <Card.Footer
        ><Button href={resolve("/login")} variant="outline">{deleted ? "Sign in" : "Sign in again"}</Button
        ></Card.Footer
      >
    {/if}
  </Card.Root>
</div>
