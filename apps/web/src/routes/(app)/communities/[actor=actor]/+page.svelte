<script lang="ts">
  import { Badge } from "@unset-sh/ui/components/ui/badge/index.js";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();
  const name = $derived(data.community.about?.displayName ?? data.community.handle);
</script>

<svelte:head><title>{name} · Unset</title></svelte:head>

<Card.Root class="mx-auto w-full max-w-2xl" role="region" aria-labelledby="community-title">
  <Card.Header>
    <Badge variant="outline" class="w-fit">Community</Badge>
    <Card.Title><h1 id="community-title">{name}</h1></Card.Title>
    <Card.Description>@{data.community.handle}</Card.Description>
  </Card.Header>
  <Card.Content>
    {#if data.community.about === undefined}
      <p class="text-muted-foreground">Only this community's members can see what it is about.</p>
    {:else if data.community.about.description}
      <p class="whitespace-pre-line">{data.community.about.description}</p>
    {/if}
  </Card.Content>
</Card.Root>
