<!--
  Explore: find people on Unset. A plain GET form, so it works with no script; the palette opens this page with the
  query. Each result shows only a profile's public basics and links to the member's page, which decides who sees it.
-->
<script lang="ts">
  import OfficialBadge from "#lib/components/profile/official-badge.svelte";
  import { pending } from "#lib/components/pending.ts";
  import IconButton from "#lib/components/icon-button.svelte";
  import MemberAvatar from "#lib/components/avatar/member-avatar.svelte";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import * as Alert from "@unset-sh/ui/components/ui/alert/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import { Input } from "@unset-sh/ui/components/ui/input/index.js";
  import { resolve } from "$app/paths";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head><title>{data.query === "" ? "Explore" : `${data.query} · Explore`} · Unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">Explore</h1>
    <p class="text-sm text-muted-foreground">Find people on Unset by name or handle.</p>
  </header>

  <form {@attach pending} method="GET" role="search" class="flex max-w-2xl gap-2">
    <label for="people-query" class="sr-only">Find people</label>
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

  <section aria-labelledby="people-heading" class="flex flex-col gap-3">
    <h2 id="people-heading" class="text-sm font-medium text-muted-foreground">
      {data.query === "" ? "Recently updated profiles" : `People matching “${data.query}”`}
    </h2>
    {#if data.error !== null}
      <Alert.Root variant="destructive"><Alert.Description>{data.error}</Alert.Description></Alert.Root>
    {:else if data.people.length === 0}
      <Empty.Root class="border">
        <Empty.Header>
          <Empty.Media variant="icon"><Icon name="search" /></Empty.Media>
          <Empty.Title>No one found</Empty.Title>
          <Empty.Description>
            {data.query === "" ? "No profiles yet." : "Try part of their name, or the start of their handle."}
          </Empty.Description>
        </Empty.Header>
      </Empty.Root>
    {:else}
      <ul class="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {#each data.people as person (person.did)}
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
                  ><span dir="auto" class="truncate font-medium"
                    >{person.displayName ?? person.handle ?? person.did}</span
                  ><OfficialBadge did={person.did} /></span
                >
                {#if person.handle !== undefined}
                  <span class="truncate text-sm text-muted-foreground">@{person.handle}</span>
                {/if}
                {#if person.description !== undefined}
                  <span class="mt-1 line-clamp-2 text-sm">{person.description}</span>
                {/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>
