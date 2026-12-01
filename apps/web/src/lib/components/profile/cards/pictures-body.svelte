<!--
  A pictures card, by its `show` (bodies.ts picturesShow): the first picture alone, one at a time with arrows and a
  count, or a mosaic of two and "+N". The card runs to its edge (brand's data-bleed). No picture can be drawn yet, so
  each is its placeholder (picture-placeholder.svelte).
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

{#if show === "mosaic"}
  <div role="group" aria-label={label} class="grid min-h-0 flex-1 grid-cols-[2fr_1fr] grid-rows-2 gap-1">
    {#each card.images.slice(0, 2) as image, index (index)}
      <PicturePlaceholder alt={image.alt} class={index === 0 ? "row-span-2" : ""} />
    {/each}
    {#if count > 2}
      <p class="flex items-center justify-center font-semibold">
        <span aria-hidden="true">+{count - 2}</span><span class="sr-only">and {count - 2} more pictures</span>
      </p>
    {/if}
  </div>
{:else if show === "carousel"}
  {@const image = card.images[at]}
  <div role="group" aria-roledescription="carousel" aria-label={label} class="flex min-h-0 flex-1 flex-col">
    {#if image !== undefined}<PicturePlaceholder alt={image.alt} class="flex-1" />{/if}
    <div class="flex items-center justify-between gap-2 p-2">
      <span class="text-sm" aria-live="polite">{at + 1} / {count}</span>
      <span class="flex gap-1">
        <Button type="button" variant="outline" size="icon-sm" aria-label="Previous picture" onclick={() => turn(-1)}>
          <Icon name="tabler:chevron-left" size={16} />
        </Button>
        <Button type="button" variant="outline" size="icon-sm" aria-label="Next picture" onclick={() => turn(1)}>
          <Icon name="tabler:chevron-right" size={16} />
        </Button>
      </span>
    </div>
  </div>
{:else if card.images[0] !== undefined}
  <PicturePlaceholder alt={card.images[0].alt} class="flex-1" />
{/if}
