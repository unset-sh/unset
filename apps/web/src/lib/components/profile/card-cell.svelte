<!--
  One card's place in a CardGrid: the cell `arrange` gives it on a wide screen, the next row on a narrow one. Placed by
  classes (page-grid.ts cellClass), since the page's Content-Security-Policy refuses inline styles.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import { type CardLayout, cellClass } from "#lib/page-grid.ts";

  let { place, children }: { place: CardLayout; children: Snippet } = $props();
</script>

<div class={["flex min-w-0 flex-col", cellClass(place)]}>
  {@render children()}
</div>
