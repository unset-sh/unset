<!--
  One card on a profile, of any kind: brand's card with the card's surface (data-surface), and no padding for pictures,
  code and embeds (data-bleed), around the body its kind's registry entry names (registry.ts). The editor passes the
  surface the member chose and `editing`, which makes the card itself `inert` so the board's cell keeps focus, selection and menu.
-->
<script lang="ts">
  import type { CardSize, Surface } from "@unset-sh/card-grid";
  import { type PublicCard, surfaceOf } from "#lib/card-board/cards.ts";
  import * as Card from "@unset-sh/ui/components/ui/card/index.js";
  import { bleeds, bodyOf } from "./registry.ts";

  let {
    card,
    label,
    size,
    surface,
    owner,
    editing = false,
  }: {
    card: PublicCard;
    label: string;
    size: CardSize;
    /** The DID of the profile the card is on (registry.ts BodyProps). */
    owner: string;
    surface?: Surface;
    editing?: boolean;
  } = $props();

  const Body = $derived(bodyOf(card.kind));
</script>

<Card.Root data-surface={surface ?? surfaceOf(card)} data-bleed={bleeds(card.kind) || undefined} inert={editing}>
  <Body {card} {label} {size} {owner} />
</Card.Root>
