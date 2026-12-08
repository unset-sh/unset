<script lang="ts">
  // Home, for visitors and members alike, inside the app shell. The standalone welcome page lives at /.
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  /** The load that follows the hiding action still sees the old cookie header, so the action's answer hides it too. */
  const shown = $derived(form?.hidden === "passkey" && data.reminder === "passkey" ? null : data.reminder);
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
      text: "Save your recovery key to finish setting up.",
      action: "Finish setup",
      route: "/setup/messages",
    },
  } as const;
</script>

<svelte:head>
  <title>Unset</title>
</svelte:head>

{#snippet reminder()}
  {#if form?.hidden === "passkey"}
    <p role="status" class="text-sm text-muted-foreground">
      We won’t remind you again in this browser. You can add a passkey any time in
      <a href={resolve("/(app)/settings/security")}>Settings › Security</a>.
    </p>
  {/if}
  {#if shown !== null}
    <Card.Root class="w-full" role="region" aria-labelledby="finish-setup">
      {@const card = CARD[shown]}
      <Card.Header>
        <Card.Title><h2 id="finish-setup">{card.title}</h2></Card.Title>
        <Card.Description>{card.text}</Card.Description>
      </Card.Header>
      <Card.Footer class="flex flex-wrap items-center gap-2">
        <Button href={resolve(card.route)}>{card.action}</Button>
        {#if shown === "passkey"}
          <form method="POST" action="?/hidePasskey">
            <Button type="submit" variant="ghost">Don’t remind me</Button>
          </form>
        {/if}
      </Card.Footer>
    </Card.Root>
  {/if}
{/snippet}

{#if data.shell.signedIn && actor !== null}
  {@const name = data.profile?.displayName ?? `@${actor}`}
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-6">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] md:text-3xl">Hi, {name}</h1>
      <p class="text-muted-foreground mt-2">Your starting point on Unset.</p>
    </div>
    {@render reminder()}
    <section aria-labelledby="pick-up" class="flex flex-col gap-3">
      <h2 id="pick-up" class="text-lg font-medium">Pick up where you left off</h2>
      <Card.Root class="w-full md:max-w-sm">
        <Card.Header class="flex items-center gap-3">
          <MemberAvatar
            did={data.ownActor ?? ""}
            size={48}
            class="size-12 rounded-lg"
            {...data.profile === null ? {} : { avatar: data.profile.avatar ?? null }}
          />
          <div class="grid min-w-0 gap-1">
            <Card.Title><h3>Your profile</h3></Card.Title>
            <Card.Description class="truncate">@{actor}</Card.Description>
          </div>
        </Card.Header>
        <Card.Content class="text-sm text-muted-foreground"
          >See your page as others do, or make a few changes.</Card.Content
        >
        <Card.Footer>
          <a href={resolve("/(app)/@[actor=actor]", { actor })}>Open profile →</a>
        </Card.Footer>
      </Card.Root>
    </section>
    <section aria-labelledby="find-new" class="flex flex-col gap-3">
      <h2 id="find-new" class="text-lg font-medium">Find something new</h2>
      <a class="self-start" href={resolve("/(app)/explore")}>Explore people →</a>
    </section>
  </div>
{:else}
  <div class="mx-auto grid w-full max-w-md gap-4">
    {@render reminder()}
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
              ><h1 dir="auto" class="truncate">
                {data.profile?.displayName ??
                  (data.profile?.handle === undefined ? "Your page" : `@${data.profile.handle}`)}
              </h1></Card.Title
            >
            <Card.Description class="truncate">
              {data.profile?.handle === undefined ? "Your page on Unset." : `@${data.profile.handle}`}
            </Card.Description>
          {:else}
            <Card.Title><h1>Early app preview</h1></Card.Title>
            <Card.Description>Explore people and open public pages without an account.</Card.Description>
          {/if}
        </div>
      </Card.Header>
      {#if !data.shell.signedIn}
        <Card.Content class="flex flex-col gap-4 text-sm text-muted-foreground">
          <p>Sign in with your account handle, like you.bsky.social, to set up your page.</p>
          <p>Parts marked Soon aren’t ready yet.</p>
        </Card.Content>
      {/if}
      <Card.Footer class="gap-2">
        {#if data.shell.signedIn}
          <Button href={resolve("/(app)/settings/profile")}>Set up your page</Button>
        {:else}
          <Button href={resolve("/login")}>Sign in</Button>
          <Button href={resolve("/")} variant="outline" data-sveltekit-reload>Back to welcome</Button>
        {/if}
      </Card.Footer>
    </Card.Root>
  </div>
{/if}
