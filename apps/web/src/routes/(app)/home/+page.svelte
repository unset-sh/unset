<script lang="ts">
  // Home, for visitors and members alike, inside the app shell. The standalone welcome page lives at /.
  import { resolve } from "$app/paths";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head>
  <title>Unset</title>
</svelte:head>

<div class="mx-auto w-full max-w-md">
  <Card.Root class="w-full">
    <Card.Header>
      <Card.Title><h1>Unset</h1></Card.Title>
      <Card.Description>Your profile on the AT Protocol network.</Card.Description>
    </Card.Header>
    <Card.Footer class="gap-2">
      {#if data.shell.signedIn}
        <Button href={resolve("/(app)/settings/profile")}>Your profile</Button>
      {:else}
        <Button href={resolve("/login")}>Sign in</Button>
      {/if}
    </Card.Footer>
  </Card.Root>
</div>
