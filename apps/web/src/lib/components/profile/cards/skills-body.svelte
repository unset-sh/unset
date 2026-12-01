<!--
  A skills card: brand's chips (data-chips), as many as the card's size has room for (bodies.ts skillsShown), and the rest folded
  into "+N", which names them to a screen reader and on hover.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import * as Card from "#lib/components/ui/card/index.js";
  import { skillsShown } from "./bodies.ts";

  let { card, label, size }: { card: CardOf<"skills">; label: string; size: CardSize } = $props();

  const shown = $derived(skillsShown(card.items.length, size));
  const folded = $derived(card.items.slice(shown));
</script>

<Card.Content>
  <ul data-chips aria-label={label}>
    {#each card.items.slice(0, shown) as skill, index (index)}
      <li data-chip>{skill}</li>
    {/each}
    {#if folded.length > 0}
      <li data-chip title={folded.join(", ")}>
        <span aria-hidden="true">+{folded.length}</span>
        <span class="sr-only">and {folded.join(", ")}</span>
      </li>
    {/if}
  </ul>
</Card.Content>
