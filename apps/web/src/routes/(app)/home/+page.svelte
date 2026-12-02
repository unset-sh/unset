<script lang="ts">
  // Home, for visitors and members alike, inside the app shell. The standalone welcome page lives at /.
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { resolve } from "$app/paths";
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
        {#if data.ownActor === null}
          <Button href={resolve("/(app)/settings/profile")}>Set up your page</Button>
        {:else}
          {@const own = resolve("/(app)/me/@[actor=actor]", { actor: data.ownActor })}
          <Button href={own}>Edit your page</Button>
          <Button href={resolve("/(app)/@[actor=actor]", { actor: data.ownActor })} variant="outline"
            >View your public page</Button
          >
        {/if}
      {:else}
        <Button href={resolve("/login")}>Sign in</Button>
      {/if}
    </Card.Footer>
  </Card.Root>
</div>
