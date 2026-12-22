<script lang="ts">
  import { resolve } from "$app/paths";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { Kbd } from "@unset-sh/ui/components/ui/kbd/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const signedIn = $derived(data.shell.signedIn);
</script>

<svelte:head><title>Help · unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">Help</h1>
    <p class="text-muted-foreground">How unset works, and where to ask when something is unclear.</p>
  </header>

  <Card.Root role="region" aria-labelledby="help-start">
    <Card.Header><Card.Title><h2 id="help-start">Getting started</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      <p>
        unset signs you in with an AT Protocol account, the same kind Bluesky uses. Your handle and your data stay on
        your own data server, and you can take them with you.
      </p>
      <p>
        {#if signedIn}
          Your page is yours to arrange from cards: text, pictures, links and more.
          <a class="underline" href={resolve("/(app)/settings/profile")}>Edit your page</a> to set your name, picture and
          description.
        {:else}
          <a class="underline" href={resolve("/login")}>Sign in</a> with your handle, like you.bsky.social, to set up your
          page.
        {/if}
      </p>
    </Card.Content>
  </Card.Root>

  <Card.Root role="region" aria-labelledby="help-privacy">
    <Card.Header><Card.Title><h2 id="help-privacy">Who sees what</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      <p>
        Your name, picture and description are public. Your page can be for everyone, your followers, your friends,
        close friends you choose, or only you. Pictures you upload are private until a card you share shows them.
      </p>
      <p>
        When you choose fewer people, everyone else on unset stops seeing the page or card at once, even if your account
        provider is not answering. Your choice is saved there once it answers. If you choose more people while it is not
        answering, nothing changes, and you are asked to try again. A card or picture you delete is gone for everyone
        else at once too. If your account provider can't delete it yet, unset tries again; if it refuses, unset asks you
        what to do.
      </p>
      {#if signedIn}
        <p>
          <a class="underline" href={resolve("/(app)/settings/privacy")}>Privacy settings</a> set your page's audience
          and your close friends.
          <a class="underline" href={resolve("/(app)/settings/search")}>Search settings</a> decide whether search engines
          may list your page.
        </p>
      {/if}
    </Card.Content>
  </Card.Root>

  <Card.Root role="region" aria-labelledby="help-people">
    <Card.Header><Card.Title><h2 id="help-people">People, messages and communities</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      <p>
        Anyone can follow you. Friends is a request the other person accepts. Messages are end-to-end encrypted: your
        keys stay on your devices, and a recovery key lets you read your history on a new one.
      </p>
      <p>A community has its own page and members. Anyone signed in can start one from Create.</p>
    </Card.Content>
  </Card.Root>

  <Card.Root role="region" aria-labelledby="help-safety">
    <Card.Header><Card.Title><h2 id="help-safety">Staying safe</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      <p>
        The menu on someone's page lets you mute, block or report them. Blocking hides your pages for followers and
        friends from them, and they are not told. Reports go to unset's moderators.
      </p>
      {#if signedIn}
        <p>
          <a class="underline" href={resolve("/(app)/settings/blocked")}>People you manage</a> lists who you muted or blocked.
        </p>
      {/if}
    </Card.Content>
  </Card.Root>

  <Card.Root role="region" aria-labelledby="help-data">
    <Card.Header><Card.Title><h2 id="help-data">Your account and data</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      <p>
        {#if signedIn}
          <a class="underline" href={resolve("/(app)/settings/security")}>Security</a> lists your passkeys and signed-in
          browsers. <a class="underline" href={resolve("/(app)/settings/account")}>Account</a> is where you sign out or delete
          your account.
        {:else}
          Once signed in, settings list your passkeys and signed-in browsers, and let you delete your account.
        {/if}
      </p>
      <p>Press <Kbd>?</Kbd> anywhere to see the keyboard shortcuts.</p>
    </Card.Content>
  </Card.Root>

  <Card.Root role="region" aria-labelledby="help-ask">
    <Card.Header><Card.Title><h2 id="help-ask">Still stuck?</h2></Card.Title></Card.Header>
    <Card.Content class="flex flex-col gap-3 text-sm">
      {#if data.support === null}
        <p>unset is an early preview, and its support contact is not published yet.</p>
      {:else}
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a mailto: or another site's link -->
        <p>Write to <a class="underline" href={data.support.href}>{data.support.label}</a>.</p>
      {/if}
      <nav aria-label="Legal pages" class="flex flex-wrap gap-4">
        <a class="underline" href={resolve("/legal/[document=legal]", { document: "terms" })}>Terms</a>
        <a class="underline" href={resolve("/legal/[document=legal]", { document: "privacy" })}>Privacy</a>
      </nav>
    </Card.Content>
  </Card.Root>
</div>
