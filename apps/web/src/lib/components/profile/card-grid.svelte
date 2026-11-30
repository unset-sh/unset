<!--
  A page's grid (#lib/page-grid.ts): five columns on a wide screen, one below that. Its children are CardCells, in the
  order `arrange` returns, top-left first, which is also the order the one narrow column reads in.
-->
<script lang="ts">
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();
</script>

<div class="grid grid-cols-1 gap-6 lg:grid-cols-5">
  {@render children()}
</div>
