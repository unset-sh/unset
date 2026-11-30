<!-- One card's place in a CardGrid: the cell `arrange` gives it on a wide screen, the next row on a narrow one. -->
<script lang="ts">
  import type { Snippet } from "svelte";
  import type { CardLayout } from "#lib/page-grid.ts";

  let { place, children }: { place: CardLayout; children: Snippet } = $props();
</script>

<div
  class="flex min-w-0 flex-col lg:[grid-column:var(--card-column)] lg:[grid-row:var(--card-row)]"
  style:--card-column="{place.x + 1} / span {place.w}"
  style:--card-row="{place.y + 1} / span {place.h}"
>
  {@render children()}
</div>
