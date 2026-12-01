<!--
  An article card: what the member saved about a post (its cover, title, description, site and date), linking to it in
  a new tab outside SvelteKit's router (rel="external"), which it says (NEW_TAB_NOTE). The card is a group named by
  its label. The page never fetches the post (packages/lexicons/docs/decisions/0001-card-grid-format.md). No cover
  can be drawn yet, so it is its placeholder.
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { articleHost, NEW_TAB_NOTE, publishedDay } from "./bodies.ts";
  import PicturePlaceholder from "./picture-placeholder.svelte";

  let { card, label }: { card: CardOf<"article">; label: string } = $props();

  const day = $derived(publishedDay(card.publishedAt));
  const href = $derived(httpHref(card.uri));
</script>

<Card.Content
  role="group"
  aria-label={label}
  class={["grid min-h-0 flex-1 gap-4", card.cover !== undefined && "grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"]}
>
  {#if card.cover !== undefined}<PicturePlaceholder alt={card.cover.alt} />{/if}
  <div class="flex min-w-0 flex-col gap-1">
    <Card.Title>
      {#if href === undefined}
        {card.title}
      {:else}
        <a {href} rel="external noopener noreferrer" target="_blank" aria-describedby={NEW_TAB_NOTE}>{card.title}</a>
      {/if}
    </Card.Title>
    {#if card.description !== undefined}
      <Card.Description class="line-clamp-3">{card.description}</Card.Description>
    {/if}
    <span class="mt-auto text-sm text-muted-foreground">
      {articleHost(card.uri)}{#if day !== undefined && card.publishedAt !== undefined}
        · <time datetime={card.publishedAt}>{day}</time>{/if}
    </span>
  </div>
</Card.Content>
