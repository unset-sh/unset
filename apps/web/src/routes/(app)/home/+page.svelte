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

<div class="mx-auto grid w-full max-w-md gap-4">
  {#if data.reminder !== null}
    <Card.Root class="w-full" role="region" aria-labelledby="finish-setup">
      <Card.Header>
        <Card.Title
          ><h2 id="finish-setup">{data.reminder === "setup" ? "Finish setting up" : "Set up messages"}</h2></Card.Title
        >
        <Card.Description>
          {data.reminder === "setup"
            ? "A few steps are left before Unset is yours. Your progress is saved."
            : "Your account is ready. Messages can wait until you're ready."}
        </Card.Description>
      </Card.Header>
      <Card.Footer>
        <Button href={resolve(data.reminder === "setup" ? "/setup" : "/setup/messages")}>Finish setup</Button>
      </Card.Footer>
    </Card.Root>
  {/if}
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
