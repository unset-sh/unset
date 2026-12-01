<!--
  One card on a profile, of any kind: brand's card with the card's surface (data-surface) and, for pictures and code,
  no padding (data-bleed), around the body its kind's registry entry names (registry.ts). The public page and the
  editor draw every card but the editor's text cards through this; the editor passes the surface the member chose,
  which may not be saved yet.
-->
<script lang="ts">
  import type { CardSize, Surface } from "@unset-sh/card-grid";
  import { type PublicCard, surfaceOf } from "#lib/card-board/cards.ts";
  import * as Card from "#lib/components/ui/card/index.js";
  import { bleeds, bodyOf } from "./registry.ts";

  let { card, label, size, surface }: { card: PublicCard; label: string; size: CardSize; surface?: Surface } = $props();

  const Body = $derived(bodyOf(card.kind));
</script>

<Card.Root data-surface={surface ?? surfaceOf(card)} data-bleed={bleeds(card.kind) || undefined}>
  <Body {card} {label} {size} />
</Card.Root>
