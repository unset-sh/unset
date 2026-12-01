<!--
  A skills card: brand's badges, as many as the card's size has room for (bodies.ts skillsShown), and the rest folded
  into "+N", which names them to a screen reader and on hover.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { skillsShown } from "./bodies.ts";

  let { card, label, size }: { card: CardOf<"skills">; label: string; size: CardSize } = $props();

  const shown = $derived(skillsShown(card.items.length, size));
  const folded = $derived(card.items.slice(shown));
</script>

<Card.Content>
  <ul aria-label={label} class="flex flex-wrap content-start gap-2">
    {#each card.items.slice(0, shown) as skill, index (index)}
      <li><Badge variant="secondary">{skill}</Badge></li>
    {/each}
    {#if folded.length > 0}
      <li>
        <Badge variant="outline" title={folded.join(", ")}>
          <span aria-hidden="true">+{folded.length}</span>
          <span class="sr-only">and {folded.join(", ")}</span>
        </Badge>
      </li>
    {/if}
  </ul>
</Card.Content>
