<!--
  A links card, by its `show` (bodies.ts linksShow): a list of icons with labels, or icons only, each named by its
  label. Only an http(s) address is a link (the API drops any other, and the page checks again with httpHref, whose
  normalised address is the one drawn); a link opens in a new tab outside SvelteKit's router (rel="external"), as a
  text card's links do, and says so (NEW_TAB_NOTE). The list scrolls inside its cell as a text card's words do, so the
  region takes focus to scroll from the keyboard. Brand draws the rows (data-link-list) and the icon tiles
  (data-link-icons).
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { linkIcon, linkLabel, linksShow, NEW_TAB_NOTE } from "./bodies.ts";

  let { card, label, size }: { card: CardOf<"links">; label: string; size: CardSize } = $props();

  const titleId = $props.id();
  const show = $derived(linksShow(card, size));
  const items = $derived(
    card.items.flatMap((item) => {
      const href = httpHref(item.uri);
      return href === undefined ? [] : [{ item, href }];
    }),
  );
</script>

{#if card.title !== undefined}
  <Card.Header>
    <Card.Title id={titleId}>{card.title}</Card.Title>
  </Card.Header>
{/if}
<Card.Content data-board-scroll tabindex={0} role="region" aria-label={label}>
  <ul
    data-link-list={show === "list" || undefined}
    data-link-icons={show === "icons" || undefined}
    aria-labelledby={card.title === undefined ? undefined : titleId}
  >
    {#each items as { item, href }, index (index)}
      <li>
        <a
          {href}
          rel="external noopener noreferrer"
          target="_blank"
          aria-describedby={NEW_TAB_NOTE}
          aria-label={show === "icons" ? linkLabel(item) : undefined}
          title={show === "icons" ? linkLabel(item) : item.description}
        >
          <Icon name={linkIcon(item)} />
          {#if show === "list"}
            <span>{linkLabel(item)}</span>
            <Icon name="tabler:arrow-up-right" size={16} data-arrow aria-hidden="true" />
          {/if}
        </a>
      </li>
    {/each}
  </ul>
</Card.Content>
