<script lang="ts">
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { Icon } from "@unset-sh/ui/components/icon/index.js";
  import { Button } from "@unset-sh/ui/components/ui/button/index.js";
  import * as Empty from "@unset-sh/ui/components/ui/empty/index.js";
  import * as Item from "@unset-sh/ui/components/ui/item/index.js";
  import LoadProblem from "#lib/components/load-problem/load-problem.svelte";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
</script>

<svelte:head><title>Communities · unset</title></svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6">
  <header class="flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">Communities</h1>
      <p class="text-muted-foreground">
        A community has its own address, members and pages. Its members decide who can see what.
      </p>
    </div>
    {#if data.signedIn}
      <Button href={resolve("/(app)/communities/new")}><Icon name="community" />Start a community</Button>
    {/if}
  </header>

  {#if !data.signedIn}
    <p class="text-sm">
      <a class="underline" href="{resolve('/login')}?next={encodeURIComponent(page.url.pathname)}">Sign in</a> to join communities
      and start your own.
    </p>
  {:else}
    <section aria-labelledby="yours-title" class="flex flex-col gap-3">
      <h2 id="yours-title" class="text-lg font-medium">Your communities</h2>
      {#if data.communities === null}
        <LoadProblem title="Your communities couldn't be loaded" />
      {:else if data.communities.length === 0}
        <Empty.Root class="border">
          <Empty.Header>
            <Empty.Title>You're not in a community yet</Empty.Title>
            <Empty.Description>Start one, or open a community's page from a link to join it.</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <ul class="flex flex-col gap-2">
          {#each data.communities as community (community.did)}
            <li>
              <Item.Root variant="outline">
                {#snippet child({ props })}
                  <a {...props} href={resolve("/(app)/communities/[actor=actor]", { actor: community.handle })}>
                    <Item.Content>
                      <Item.Title>{community.displayName ?? community.handle}</Item.Title>
                      <Item.Description>@{community.handle}</Item.Description>
                    </Item.Content>
                  </a>
                {/snippet}
              </Item.Root>
            </li>
          {/each}
        </ul>
        {#if data.more}
          <p class="text-sm text-muted-foreground">Your communities go on after these {data.communities.length}.</p>
        {/if}
      {/if}
    </section>
  {/if}
</div>
