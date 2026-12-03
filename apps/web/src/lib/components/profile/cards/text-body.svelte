<!-- A text card's words, as the page has always drawn them: the markdown, scrolling inside its cell. -->
<script lang="ts">
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import MarkdownDocument from "#lib/components/markdown-body/markdown-document.svelte";

  let { card, label }: { card: CardOf<"text">; label: string } = $props();
</script>

<!-- A card's words scroll inside its cell, so the region takes focus to scroll from the keyboard. -->
<Card.Content data-board-scroll tabindex={0} role="region" aria-label={label}>
  <MarkdownDocument content={card.text} />
</Card.Content>
