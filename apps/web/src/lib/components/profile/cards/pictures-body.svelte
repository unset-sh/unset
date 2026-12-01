<!--
  A pictures card, by its `show` (bodies.ts picturesShow): the first picture alone, one at a time with arrows and a
  count, or a mosaic of two and "+N". The card runs to its edge (brand's data-bleed). No picture can be drawn yet, so
  each is its placeholder (picture-placeholder.svelte). Brand's pictures recipe (data-pictures, data-layout) lays
  the tiles out and floats the carousel's count and arrows over its picture.
-->
<script lang="ts">
  import type { CardSize } from "@unset-sh/card-grid";
  import type { CardOf } from "#lib/card-board/cards.ts";
  import { Icon } from "#lib/components/icon/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import { picturesShow } from "./bodies.ts";
  import PicturePlaceholder from "./picture-placeholder.svelte";

  let { card, label, size }: { card: CardOf<"pictures">; label: string; size: CardSize } = $props();

  const show = $derived(picturesShow(card, size));
  const count = $derived(card.images.length);
  let chosen = $state(0);
  /** The picture the carousel shows; a card that lost pictures since shows its last. */
  const at = $derived(Math.min(chosen, count - 1));
  const turn = (by: 1 | -1) => (chosen = (at + by + count) % count);
</script>

<div
  data-pictures
  data-layout={show === "mosaic" ? "mosaic" : show === "carousel" ? "carousel" : "one"}
  role="group"
  aria-roledescription={show === "carousel" ? "carousel" : undefined}
  aria-label={label}
>
  {#if show === "mosaic"}
    {#each card.images.slice(0, 2) as image, index (index)}
      <PicturePlaceholder alt={image.alt} />
    {/each}
    {#if count > 2}
      <p data-picture data-more>
        <span aria-hidden="true">+{count - 2}</span><span class="sr-only">and {count - 2} more pictures</span>
      </p>
    {/if}
  {:else if show === "carousel"}
    {@const image = card.images[at]}
    {#if image !== undefined}<PicturePlaceholder alt={image.alt} />{/if}
    <div data-carousel-controls>
      <span data-carousel-count aria-live="polite">{at + 1} / {count}</span>
      <span data-carousel-arrows>
        <Button type="button" variant="outline" size="icon-sm" aria-label="Previous picture" onclick={() => turn(-1)}>
          <Icon name="tabler:chevron-left" size={16} />
        </Button>
        <Button type="button" variant="outline" size="icon-sm" aria-label="Next picture" onclick={() => turn(1)}>
          <Icon name="tabler:chevron-right" size={16} />
        </Button>
      </span>
    </div>
  {:else if card.images[0] !== undefined}
    <PicturePlaceholder alt={card.images[0].alt} />
  {/if}
</div>
