<script lang="ts">
  // Home, for visitors and members alike, inside the app shell. The standalone welcome page lives at /.
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { resolve } from "$app/paths";
  import { since } from "#lib/home/since.ts";
  import { BREAKS } from "#lib/focus/break.ts";
  import type { PageProps } from "./$types";

  let { data, form }: PageProps = $props();
  /** The load that follows the hiding action still sees the old cookie header, so the action's answer hides it too. */
  const shown = $derived(form?.hidden === "passkey" && data.reminder === "passkey" ? null : data.reminder);
  /** The member's page address: their handle, read back as their DID when the profile could not be read. */
  const actor = $derived(data.profile?.handle ?? data.ownActor);
  const starters = $derived(form?.hidden === "starters" ? null : data.starters);
  const news = $derived(data.breakUntil === null ? since(data.bell, data.chatUnread, data.hideCounts) : null);
  const breakDay = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const CARD = {
    setup: {
      title: "Finish setting up",
      text: "A few steps are left before unset is yours. Your progress is saved.",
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
      action: "Save your recovery key",
      route: "/setup/messages",
    },
  } as const;
  const ICONS = {
    people: "community",
    communities: "tabler:users",
    plugins: "apps",
    security: "private",
    messages: "comment",
  } as const;
  const PLACES = [
    {
      label: "Pictures",
      hint: "Upload and crop the pictures your cards show",
      icon: "carousel",
      route: "/(app)/me/pictures",
    },
    { label: "Bookmarks", hint: "Pages and cards you saved for later", icon: "saved", route: "/(app)/me/bookmarks" },
    {
      label: "Communities",
      hint: "Groups you belong to, or start one",
      icon: "community",
      route: "/(app)/communities",
    },
    {
      label: "Notifications",
      hint: "Friend requests and account alerts",
      icon: "notifications",
      route: "/(app)/notifications",
    },
  ] as const;
</script>

<svelte:head>
  <title>Dashboard · unset</title>
</svelte:head>

{#snippet reminder()}
  {#if form?.hidden === "passkey"}
    <p role="status" class="text-sm text-muted-foreground">
      We won’t remind you again in this browser. You can add a passkey any time in
      <a class="underline" href={resolve("/(app)/settings/security")}>Settings › Security</a>.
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
          <form method="POST" autocomplete="off" action="?/hidePasskey">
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
      <p class="text-muted-foreground mt-2">Your starting point on unset.</p>
    </div>
    {@render reminder()}
    {#if form?.hidden === "starters"}
      <p role="status" class="text-sm text-muted-foreground">
        Hidden in this browser. Your page is ready whenever you are.
      </p>
    {/if}
    {#if starters !== null}
      {@const done = starters.filter((step) => step.done).length}
      <Card.Root class="w-full" role="region" aria-labelledby="get-started">
        <Card.Header>
          <Card.Title><h2 id="get-started">Get started</h2></Card.Title>
          <Card.Description
            >{done} of {starters.length} done. Take them in any order, whenever you like.</Card.Description
          >
        </Card.Header>
        <Card.Content>
          <ul class="m-0 grid list-none gap-1 p-0">
            {#each starters as step (step.id)}
              {@const href =
                step.id === "card"
                  ? resolve("/(app)/me/@[actor=actor]", { actor })
                  : resolve("/(app)/settings/profile")}
              <li>
                <a
                  {href}
                  class="flex min-h-11 items-center gap-3 rounded-lg px-2 py-2 text-foreground no-underline hover:bg-accent focus-visible:bg-accent"
                >
                  <span
                    class={[
                      "flex size-6 shrink-0 items-center justify-center rounded-full border",
                      step.done && "border-primary bg-primary text-primary-foreground",
                    ]}
                  >
                    {#if step.done}<Icon name="done" size={16} />{/if}
                  </span>
                  <span class="grid min-w-0">
                    <span class={["font-medium", step.done && "text-muted-foreground line-through"]}>{step.title}</span>
                    <span class="text-sm text-muted-foreground">{step.hint}</span>
                  </span>
                  <span class="sr-only">{step.done ? "(done)" : ""}</span>
                </a>
              </li>
            {/each}
          </ul>
        </Card.Content>
        <Card.Footer>
          <form method="POST" autocomplete="off" action="?/hideStarters">
            <Button type="submit" variant="ghost">Hide this</Button>
          </form>
        </Card.Footer>
      </Card.Root>
    {/if}
    {#if news !== null}
      <section aria-labelledby="since" class="flex flex-col gap-3">
        <h2 id="since" class="text-lg font-medium">
          {news.state === "caught-up" ? "You’re caught up" : "Since your last visit"}
        </h2>
        {#if news.state === "caught-up"}
          <p class="text-muted-foreground">Nothing new since you last looked. Enjoy the quiet, or make something.</p>
        {:else}
          <ul class="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
            {#each news.lines as line (line.key)}
              {@const row =
                "flex min-h-11 items-center gap-3 rounded-lg border bg-card px-3 py-2 font-medium text-foreground no-underline hover:bg-accent focus-visible:bg-accent"}
              <li>
                {#if line.key === "messages"}
                  {#if data.shell.chat !== null}
                    <a href="{data.shell.chat}/" rel="external" class={row}
                      ><Icon name={ICONS[line.key]} size={20} />{line.text}</a
                    >
                  {/if}
                {:else}
                  <a href="{resolve('/(app)/notifications')}?f={line.key}" class={row}
                    ><Icon name={ICONS[line.key]} size={20} />{line.text}</a
                  >
                {/if}
              </li>
            {/each}
          </ul>
          {#if news.more}
            <a data-role="text-link" class="self-start" href={resolve("/(app)/notifications")}>See everything new →</a>
          {/if}
        {/if}
      </section>
    {/if}
    {#if data.breakUntil !== null}
      <Card.Root class="w-full" role="region" aria-labelledby="on-break">
        <Card.Header>
          <Card.Title><h2 id="on-break">You’re on a break</h2></Card.Title>
          <Card.Description
            >Until {breakDay.format(new Date(data.breakUntil))}, this browser leaves out counts and news. Nothing is
            lost: everything waits for you.</Card.Description
          >
        </Card.Header>
        <Card.Footer>
          <form method="POST" autocomplete="off" action="?/endBreak">
            <Button type="submit" variant="outline">End the break</Button>
          </form>
        </Card.Footer>
      </Card.Root>
    {:else}
      <details class="group self-start">
        <summary class="min-h-11 cursor-pointer py-2 text-sm text-muted-foreground">Take a break</summary>
        <form method="POST" autocomplete="off" action="?/takeBreak" class="flex flex-wrap items-center gap-2 pt-2">
          <p id="break-hint" class="w-full text-sm text-muted-foreground">
            Hide counts and news in this browser for a while. You can come back early any time.
          </p>
          {#each BREAKS as choice (choice.days)}
            <Button
              type="submit"
              name="days"
              value={String(choice.days)}
              variant="outline"
              aria-describedby="break-hint">{choice.label}</Button
            >
          {/each}
        </form>
      </details>
    {/if}
    {#if form?.break === "ended"}
      <p role="status" class="text-sm text-muted-foreground">Welcome back.</p>
    {/if}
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
            <Card.Title><h3>Your page</h3></Card.Title>
            <Card.Description class="truncate">@{actor}</Card.Description>
          </div>
        </Card.Header>
        <Card.Content class="text-sm text-muted-foreground"
          >See your page as others do, or make a few changes.</Card.Content
        >
        <Card.Footer>
          <a data-role="text-link" href={resolve("/(app)/@[actor=actor]", { actor })}>Open page →</a>
        </Card.Footer>
      </Card.Root>
    </section>
    <section aria-labelledby="your-things" class="flex flex-col gap-3">
      <h2 id="your-things" class="text-lg font-medium">Your things</h2>
      <ul class="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
        {#each PLACES as place (place.label)}
          <li>
            <a
              href={resolve(place.route)}
              class="flex min-h-11 items-center gap-3 rounded-lg border bg-card px-3 py-2 text-foreground no-underline hover:bg-accent focus-visible:bg-accent"
            >
              <Icon name={place.icon} size={20} />
              <span class="grid min-w-0">
                <span class="font-medium">{place.label}</span>
                <span class="text-sm text-muted-foreground">{place.hint}</span>
              </span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
    <section aria-labelledby="find-new" class="flex flex-col gap-3">
      <h2 id="find-new" class="text-lg font-medium">Find something new</h2>
      <a data-role="text-link" class="self-start" href={resolve("/(app)/explore")}>Explore →</a>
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
              {data.profile?.handle === undefined ? "Your page on unset." : `@${data.profile.handle}`}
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
