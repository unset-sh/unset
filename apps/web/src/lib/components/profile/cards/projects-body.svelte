<!--
  A projects card: its title, then its projects side by side, each with its tag and, unless `show` is titles, its
  description. A project with an http(s) address is a link that opens in a new tab, outside SvelteKit's router
  (rel="external") and says so (NEW_TAB_NOTE). Brand's projects recipe scrolls the list sideways itself, so the list
  takes focus and the keyboard scrolls it too.
-->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as Card from "#lib/components/ui/card/index.js";
  import { httpHref } from "#lib/components/ui/markdown-body/display-markdown.ts";
  import { NEW_TAB_NOTE } from "./bodies.ts";

  let { card, label }: { card: CardOf<"projects">; label: string } = $props();

  const titleId = $props.id();
</script>

{#if card.title !== undefined}
  <Card.Header>
    <Card.Title id={titleId}>{card.title}</Card.Title>
  </Card.Header>
{/if}
<Card.Content class="min-h-0 flex-1">
  <!-- The list is the element that scrolls (brand's recipe), and a scrolling element takes focus so the keyboard can
       scroll it (WCAG 2.1.1), like code-block-content's <pre>. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <ul
    data-projects
    tabindex={0}
    aria-labelledby={card.title === undefined ? undefined : titleId}
    aria-label={card.title === undefined ? label : undefined}
  >
    {#each card.items as item, index (index)}
      {@const href = item.uri === undefined ? undefined : httpHref(item.uri)}
      <li data-project>
        {#if href === undefined}
          <strong>{item.title}</strong>
        {:else}
          <a {href} rel="external noopener noreferrer" target="_blank" aria-describedby={NEW_TAB_NOTE}>{item.title}</a>
        {/if}
        {#if card.show !== "titles" && item.description !== undefined}
          <p>{item.description}</p>
        {/if}
        {#if item.tag !== undefined}<span data-project-meta>{item.tag}</span>{/if}
      </li>
    {/each}
  </ul>
</Card.Content>
