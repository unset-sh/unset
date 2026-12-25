<!--
  Explore: find people on unset, and with no search the newest members first, open to visitors too. A plain GET form
  and plain page links, so it works with no script; the palette opens this page with the query. Each result shows only a profile's public basics and links to
  the member's page, which decides who sees it.
-->
<script lang="ts">
  import { hasName, profileName } from "#lib/profile/path.ts";
  import OfficialBadge from "#lib/profile/official-badge.svelte";
  import { pending } from "#lib/components/pending.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  type Person = NonNullable<PageProps["data"]["people"]>[number];

  let { data }: PageProps = $props();
  const pageHref = (page: number) => {
    const parts = [
      ...(data.query === "" ? [] : [`q=${encodeURIComponent(data.query)}`]),
      ...(page > 1 ? [`page=${page}`] : []),
    ];
    return `${resolve("/(app)/explore")}${parts.length === 0 ? "" : `?${parts.join("&")}`}`;
  };
</script>

<svelte:head><title>{data.query === "" ? "Explore" : `${data.query} · Explore`} · unset</title></svelte:head>

{#snippet personCard(person: Person)}
  {@const actor = person.handle ?? person.did}
  <li>
    <a
      href={resolve("/(app)/@[actor=actor]", { actor })}
      class="flex h-full items-start gap-3 rounded-xl border bg-card p-4 no-underline transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span class="relative flex shrink-0 overflow-hidden rounded-full">
        <MemberAvatar did={person.did} size={48} avatar={person.avatar ?? null} />
      </span>
      <span class="flex min-w-0 flex-col">
        <span class="flex min-w-0 items-center gap-1"
          ><span dir="auto" class="truncate font-medium">{profileName(person)}</span><OfficialBadge
            did={person.did}
          /></span
        >
        {#if (person.handle ?? person.lastHandle) !== undefined && hasName(person)}
          <span class="truncate text-sm text-muted-foreground">@{person.handle ?? person.lastHandle}</span>
        {/if}
        {#if person.description !== undefined}
          <span class="mt-1 line-clamp-2 text-sm">{person.description}</span>
        {/if}
      </span>
    </a>
  </li>
{/snippet}

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">Explore</h1>
    <p class="text-sm text-muted-foreground">
      Search people on unset by name, handle or what they say about themselves.
    </p>
  </header>

  {#if !data.signedIn}
    <section
      aria-labelledby="visitor-heading"
      class="flex flex-col gap-2 rounded-xl border bg-card p-4 sm:flex-row sm:items-center"
    >
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <h2 id="visitor-heading" class="text-sm font-medium">You're browsing as a visitor</h2>
        <p class="text-sm text-muted-foreground">
          Anyone can look around and open public pages. Sign in to follow people and make your own page.
        </p>
      </div>
      <div class="flex gap-2">
        <Button href={resolve("/login")} size="sm">Sign in</Button>
      </div>
    </section>
  {/if}

  <form {@attach pending} method="GET" role="search" class="flex max-w-2xl gap-2">
    <label for="people-query" class="sr-only">Search people</label>
    <Input
      id="people-query"
      type="search"
      name="q"
      value={data.query}
      maxlength={256}
      placeholder="Name or handle"
      autocomplete="off"
    />
    <IconButton type="submit" icon="search" label="Search people" size="icon" />
  </form>

  {#if data.newMembers === null}
    <section aria-labelledby="new-members-heading" class="flex flex-col gap-3">
      <h2 id="new-members-heading" class="text-sm font-medium text-muted-foreground">New members</h2>
      <LoadProblem title="New members couldn't be loaded" />
    </section>
  {:else if data.newMembers !== undefined && data.newMembers.length > 0}
    <section aria-labelledby="new-members-heading" class="flex flex-col gap-3">
      <h2 id="new-members-heading" class="text-sm font-medium text-muted-foreground">New members</h2>
      <ul class="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {#each data.newMembers as person (person.did)}
          {@render personCard(person)}
        {/each}
      </ul>
    </section>
  {/if}

  {#if data.communities === null}
    <section aria-labelledby="communities-heading" class="flex flex-col gap-3">
      <h2 id="communities-heading" class="text-sm font-medium text-muted-foreground">Communities</h2>
      <LoadProblem title="Communities couldn't be loaded" />
    </section>
  {:else if data.communities !== undefined && data.communities.length > 0}
    <section aria-labelledby="communities-heading" class="flex flex-col gap-3">
      <h2 id="communities-heading" class="text-sm font-medium text-muted-foreground">Communities</h2>
      <ul class="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {#each data.communities as community (community.did)}
          <li>
            <a
              href={resolve("/(app)/communities/[actor=actor]", { actor: community.handle })}
              class="flex h-full items-start gap-3 rounded-xl border bg-card p-4 no-underline transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Icon name="community" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
              <span class="flex min-w-0 flex-col">
                <span dir="auto" class="truncate font-medium">{community.displayName}</span>
                <span class="truncate text-sm text-muted-foreground">@{community.handle}</span>
                {#if community.description !== undefined}
                  <span dir="auto" class="mt-1 line-clamp-2 text-sm">{community.description}</span>
                {/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  <section aria-labelledby="people-heading" class="flex flex-col gap-3">
    <h2 id="people-heading" class="text-sm font-medium text-muted-foreground">
      {data.query === "" ? "Recently updated" : `People matching “${data.query}”`}{data.page > 1
        ? `, page ${data.page}`
        : ""}
    </h2>
    {#if data.people === null}
      <LoadProblem title={data.query === "" ? "People couldn't be loaded" : "Your search couldn't be loaded"} />
    {:else if data.people.length === 0}
      <Empty.Root class="border">
        <Empty.Header>
          <Empty.Media variant="icon"><Icon name="search" /></Empty.Media>
          <!-- People can be left out of a page after it was drawn up, so an empty one is not the end while another follows. -->
          <Empty.Title>{data.next === null ? "No one found" : "No one to show on this page"}</Empty.Title>
          <Empty.Description>
            {data.next !== null
              ? "There may be more people on the next page."
              : data.page > 1
                ? "There are no more people on this list."
                : data.query === ""
                  ? "No one has set up a page yet."
                  : "Try part of their name, or the start of their handle."}
          </Empty.Description>
        </Empty.Header>
        {#if data.page > 1}
          <Empty.Content><Button href={pageHref(1)} variant="outline">Back to the first page</Button></Empty.Content>
        {:else if data.query !== ""}
          <Empty.Content><Button href={resolve("/(app)/explore")} variant="outline">See everyone</Button></Empty.Content
          >
        {/if}
      </Empty.Root>
    {:else}
      <ul class="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {#each data.people as person (person.did)}
          {@render personCard(person)}
        {/each}
      </ul>
    {/if}
    {#if data.people !== null && (data.page > 1 || data.next !== null)}
      <nav aria-label="Pages of people" class="mt-4 flex flex-wrap items-center gap-3">
        {#if data.page > 1}<Button href={pageHref(data.page - 1)} variant="outline" rel="prev">Previous page</Button
          >{/if}
        {#if data.next !== null}<Button href={pageHref(data.next)} variant="outline" rel="next">Next page</Button>{/if}
      </nav>
    {/if}
  </section>
</div>
