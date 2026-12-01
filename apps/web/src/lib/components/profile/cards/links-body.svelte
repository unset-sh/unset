<!--
  A links card, by its `show` (bodies.ts linksShow): a list of icons with labels, or icons only, each named by its
  label. Only an http(s) address is a link (the API drops any other, and the page checks again); a link opens in a new
  tab outside SvelteKit's router (rel="external"), as a text card's links do.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { linkIcon, linkLabel, linksShow } from "./bodies.ts";

  let { card, size }: { card: CardOf<"links">; size: CardSize } = $props();

  const titleId = $props.id();
  const show = $derived(linksShow(card, size));
  const items = $derived(card.items.flatMap((item) => (httpHref(item.uri) === undefined ? [] : [item])));
</script>

{#if card.title !== undefined}
  <Card.Header>
    <Card.Title id={titleId}>{card.title}</Card.Title>
  </Card.Header>
{/if}
<Card.Content data-board-scroll>
  <ul
    aria-labelledby={card.title === undefined ? undefined : titleId}
    class={show === "icons" ? "grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-2" : "flex flex-col gap-1"}
  >
    {#each items as item, index (index)}
      <li>
        <a
          href={item.uri}
          rel="external noopener noreferrer"
          target="_blank"
          aria-label={show === "icons" ? linkLabel(item) : undefined}
          title={show === "icons" ? linkLabel(item) : item.description}
          class="flex min-h-11 items-center gap-3"
        >
          <Icon name={linkIcon(item)} />
          {#if show === "list"}
            <span class="min-w-0 flex-1 truncate">{linkLabel(item)}</span>
            <Icon name="tabler:arrow-up-right" size={16} />
          {/if}
        </a>
      </li>
    {/each}
  </ul>
</Card.Content>
