<script lang="ts">
  // Home, for visitors and members alike, inside the app shell. The standalone welcome page lives at /.
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  /** The member's page address: their handle, read back as their DID when the profile could not be read. */
  const actor = $derived(data.profile?.handle ?? data.ownActor);
  const CARD = {
    setup: {
      title: "Finish setting up",
      text: "A few steps are left before Unset is yours. Your progress is saved.",
      action: "Finish setup",
      route: "/setup",
    },
    passkey: {
      title: "Add a passkey",
      text: "Confirm sensitive actions with your face, fingerprint or screen lock.",
      action: "Add a passkey",
      route: "/setup/passkey",
    },
    messages: {
      title: "Set up messages",
      text: "Your account is ready. Messages can wait until you're ready.",
      action: "Finish setup",
      route: "/setup/messages",
    },
  } as const;
</script>

<svelte:head>
  <title>Unset</title>
</svelte:head>

<div class="mx-auto grid w-full max-w-md gap-4">
  {#if data.reminder !== null}
    <Card.Root class="w-full" role="region" aria-labelledby="finish-setup">
      {@const card = CARD[data.reminder]}
      <Card.Header>
        <Card.Title><h2 id="finish-setup">{card.title}</h2></Card.Title>
        <Card.Description>{card.text}</Card.Description>
      </Card.Header>
      <Card.Footer>
        <Button href={resolve(card.route)}>{card.action}</Button>
      </Card.Footer>
    </Card.Root>
  {/if}
  <Card.Root class="w-full">
    <Card.Header class="flex items-center gap-3">
      {#if data.shell.signedIn && data.ownActor !== null}
        <MemberAvatar
          did={data.ownActor}
          size={48}
          class="size-12 rounded-lg"
          {...data.profile === null ? {} : { avatar: data.profile.avatar ?? null }}
        />
      {/if}
      <div class="grid min-w-0 gap-1">
        {#if data.shell.signedIn}
          <Card.Title
            ><h1 class="truncate">
              {data.profile?.displayName ??
                (data.profile?.handle === undefined ? "Your page" : `@${data.profile.handle}`)}
            </h1></Card.Title
          >
          <Card.Description class="truncate">
            {data.profile?.handle === undefined ? "Your page on the AT Protocol network." : `@${data.profile.handle}`}
          </Card.Description>
        {:else}
          <Card.Title><h1>Early app preview</h1></Card.Title>
          <Card.Description>A first look at Unset. No account needed.</Card.Description>
        {/if}
      </div>
    </Card.Header>
    {#if !data.shell.signedIn}
      <Card.Content class="flex flex-col gap-4 text-sm text-muted-foreground">
        <p>Sign in with your AT Protocol handle to set up your page.</p>
        <p>Parts marked Soon aren’t ready yet.</p>
      </Card.Content>
    {/if}
    <Card.Footer class="gap-2">
      {#if data.shell.signedIn}
        {#if actor === null}
          <Button href={resolve("/(app)/settings/profile")}>Set up your page</Button>
        {:else}
          <Button href={resolve("/(app)/me/@[actor=actor]", { actor })}>Edit your page</Button>
          <Button href={resolve("/(app)/@[actor=actor]", { actor })} variant="outline">View your public page</Button>
        {/if}
      {:else}
        <Button href={resolve("/login")}>Sign in</Button>
        <Button href={resolve("/")} variant="outline" data-sveltekit-reload>Back to welcome</Button>
      {/if}
    </Card.Footer>
  </Card.Root>
</div>
